import assert from "node:assert/strict";
import { chmod, link, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CoveAppStorage, openDraft } from "@tokenfunplus/cove-sdk/desktop";

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), "cove-native-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test(
  "app storage isolates IDs, replaces data atomically and rejects unsafe paths",
  { skip: !process.geteuid },
  async t => {
    const previous = process.env.HOME;
    const home = await temporary(t);
    process.env.HOME = home;
    t.after(() => {
      if (previous === undefined) delete process.env.HOME;
      else process.env.HOME = previous;
    });
    const storage = new CoveAppStorage("example.one");
    const other = new CoveAppStorage("example.two");
    const file = "answer.txt";
    const root = join(home, process.platform === "darwin" ? "Library/Application Support" : ".local/share");
    const folder = join(root, "example.one", "CoveSDKStorage");
    const value = new Uint8Array([1, 2, 3]);
    assert.throws(() => new CoveAppStorage("../folder"));
    for (const invalid of ["../escape", "/file", ".file", "file/one", "a".repeat(129), "a..b"]) {
      await assert.rejects(storage.write(invalid, value), { code: "invalidKey" });
    }
    await assert.rejects(storage.write(file, new Uint8Array((4 << 20) + 1)), { code: "valueTooLarge" });
    await storage.write(file, value);
    assert.equal(await other.read(file), undefined);
    assert.equal((await stat(folder)).mode & 0o777, 0o700);
    assert.equal((await stat(join(folder, file))).mode & 0o777, 0o600);
    assert.deepEqual(await storage.read(file), value);
    await storage.write(file, new Uint8Array());
    assert.equal((await storage.read(file)).length, 0);
    await storage.remove(file);
    await storage.remove(file);
    assert.equal(await storage.read(file), undefined);
    const target = join(home, "target");
    await writeFile(target, "unchanged", { mode: 0o600 });
    await symlink(target, join(folder, file));
    await assert.rejects(storage.read(file), { code: "storageUnavailable" });
    await storage.write(file, value);
    assert.equal(await readFile(target, "utf8"), "unchanged");
    await link(target, join(folder, "link"));
    await assert.rejects(storage.read("link"), { code: "storageUnavailable" });
    await symlink(home, join(root, "example.link"));
    await assert.rejects(new CoveAppStorage("example.link").write(file, value), {
      code: "storageUnavailable",
    });
    await chmod(folder, 0o755);
    await assert.rejects(storage.read(file), { code: "storageUnavailable" });
  },
);

test("draft validation rejects oversized text or a missing app", async () => {
  for (const text of ["  ", "\u00e9".repeat(30001)]) {
    await assert.rejects(openDraft(text, "missing"), { code: "invalidDraft" });
  }
  await assert.rejects(openDraft("hello", "missing"), { code: "draftUnavailable" });
});

test(
  "a draft reaches only the chosen bundle helper over stdin",
  { skip: process.platform !== "darwin" },
  async t => {
    const app = join(await temporary(t), "Example.app");
    const folder = join(app, "Contents", "Helpers");
    const info = join(app, "Contents", "Info.plist");
    const helper = join(folder, "cove");
    await mkdir(folder, { recursive: true });
    await writeFile(
      helper,
      '#!/bin/sh\n[ "$#" = 1 ] && [ "$1" = draft ] || exit 1\n/bin/cat > "$0.received"\n',
      { mode: 0o700 },
    );
    const plist = id => writeFile(info, JSON.stringify({ CFBundleIdentifier: id }));
    await plist("unrelated");
    await assert.rejects(openDraft("hello", app), { code: "draftUnavailable" });
    await assert.rejects(readFile(helper + ".received"), { code: "ENOENT" });
    await plist("io.github.tokenfunplus.cove");
    const text = "Review this \u2728\n" + "x".repeat(50000);
    await openDraft(text, app);
    assert.equal(await readFile(helper + ".received", "utf8"), text);
  },
);
