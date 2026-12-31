import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants as fs } from "node:fs";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { CoveError } from "./desktop-error.js";

const limit = 4 << 20;

function validName(value: string, max: number) {
  return (
    typeof value === "string" &&
    value.length <= max &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value) &&
    !value.includes("..")
  );
}

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

async function privateDirectory(path: string, strict: boolean) {
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const info = await lstat(path);
  if (!info.isDirectory() || info.uid !== process.geteuid?.() || info.mode & (strict ? 0o077 : 0o022)) {
    throw new CoveError("storageUnavailable");
  }
}

/** Owner-only, unencrypted app data in macOS Application Support or ~/.local/share. Never store a desktop grant here. */
export class CoveAppStorage {
  readonly #appID: string;

  /** Use a fixed app identifier owned by the caller, never a value from a web page. */
  constructor(appID: string) {
    if (!validName(appID, 255)) throw new CoveError("storageUnavailable");
    this.#appID = appID;
  }

  async #withFile<T>(key: string, action: (file: string, directory: string) => Promise<T>): Promise<T> {
    if (!validName(key, 128)) throw new CoveError("invalidKey");
    try {
      if (!process.geteuid) throw new CoveError("storageUnavailable");
      const root = join(
        homedir(),
        process.platform === "darwin" ? "Library/Application Support" : ".local/share",
      );
      await mkdir(root, { recursive: true, mode: 0o700 });
      if (!(await lstat(root)).isDirectory()) throw new CoveError("storageUnavailable");
      const app = join(root, this.#appID);
      await privateDirectory(app, false);
      const directory = join(app, "CoveSDKStorage");
      await privateDirectory(directory, true);
      return await action(join(directory, key), directory);
    } catch (error) {
      if (error instanceof CoveError) throw error;
      throw new CoveError("storageUnavailable");
    }
  }

  async read(key: string): Promise<Uint8Array | undefined> {
    return this.#withFile(key, async file => {
      const handle = await open(file, fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK).catch(error => {
        if (!missing(error)) throw error;
      });
      if (!handle) return undefined;
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.nlink !== 1 || info.uid !== process.geteuid?.() || info.mode & 0o077) {
          throw new CoveError("storageUnavailable");
        }
        if (info.size > limit) throw new CoveError("valueTooLarge");
        const data = new Uint8Array(info.size);
        let offset = 0;
        while (offset < data.length) {
          const { bytesRead } = await handle.read(data, offset, data.length - offset);
          if (!bytesRead) throw new CoveError("storageUnavailable");
          offset += bytesRead;
        }
        return data;
      } finally {
        await handle.close();
      }
    });
  }

  async write(key: string, data: Uint8Array): Promise<void> {
    if (!(data instanceof Uint8Array) || data.byteLength > limit) throw new CoveError("valueTooLarge");
    return this.#withFile(key, async (file, directory) => {
      const temp = join(directory, "." + randomUUID());
      const handle = await open(temp, "wx", 0o600);
      try {
        try {
          await handle.writeFile(data);
        } finally {
          await handle.close();
        }
        await rename(temp, file);
      } catch (error) {
        await unlink(temp).catch(() => {});
        throw error;
      }
    });
  }

  async remove(key: string): Promise<void> {
    return this.#withFile(key, async file => {
      try {
        await unlink(file);
      } catch (error) {
        if (!missing(error)) throw error;
      }
    });
  }
}

function run(path: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new CoveError("draftUnavailable"));
    const child = execFile(path, args, { env: {}, timeout: 15000, maxBuffer: 4096 }, (error, output) => {
      if (error) fail();
      else resolve(output);
    });
    child.stdin?.on("error", fail).end(input);
  });
}

/** Open an editable draft after user review. Pass the absolute path of a trusted Cove.app. */
export async function openDraft(text: string, applicationPath: string): Promise<void> {
  if (typeof text !== "string" || !text.trim() || Buffer.byteLength(text) > 60000)
    throw new CoveError("invalidDraft");
  try {
    if (process.platform !== "darwin" || !isAbsolute(applicationPath))
      throw new CoveError("draftUnavailable");
    const app = await realpath(applicationPath);
    const helper = join(app, "Contents", "Helpers", "cove");
    if (!app.endsWith(".app") || (await realpath(helper)) !== helper) throw new CoveError("draftUnavailable");
    const id = await run("/usr/bin/plutil", [
      "-extract",
      "CFBundleIdentifier",
      "raw",
      "-o",
      "-",
      "--",
      join(app, "Contents", "Info.plist"),
    ]);
    if (id.trim() !== "io.github.tokenfunplus.cove") throw new CoveError("draftUnavailable");
    await run(helper, ["draft"], text);
  } catch {
    throw new CoveError("draftUnavailable");
  }
}
