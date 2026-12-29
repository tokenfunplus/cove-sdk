// Only ship the binding and its runtime dependencies, never the compiler or test projects.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = fileURLToPath(new URL("./", import.meta.url));
const out = join(root, "dist");
const files = {
  java: ["Cove.java"],
  kotlin: ["Cove.kt"],
  go: ["go.mod", "cove/cove.go", "go.js"],
  swift: ["Cove.swift"],
  python: ["cove.py", "python.js"],
  rust: ["cove.rs"],
  dart: ["cove.dart"],
};

// BSD and GNU tar differ in header metadata and padding. These short, fixed
// paths need only POSIX ustar regular files, with implicit parent directories.
function header(path, size) {
  if (Buffer.byteLength(path) > 100 || size >= 8 ** 11) throw new Error("SDK file exceeds ustar limits");
  const block = Buffer.alloc(512);
  const octal = (offset, digits, value) => block.write(value.toString(8).padStart(digits, "0"), offset);
  block.write(path);
  octal(100, 7, 0o644);
  octal(108, 7, 0); // uid
  octal(116, 7, 0); // gid
  octal(124, 11, size);
  octal(136, 11, 0); // mtime
  block.fill(0x20, 148, 156); // Count the checksum field as spaces.
  block.write("0", 156);
  block.write("ustar\0", 257);
  block.write("00", 263);
  octal(
    148,
    6,
    block.reduce((sum, byte) => sum + byte, 0),
  );
  block[154] = 0;
  return block;
}

const sums = [];
await mkdir(out, { recursive: true });
for (const [language, sources] of Object.entries(files)) {
  const name = "cove-sdk-" + language;
  const paths = new Map(sources.map(source => [source, join(root, language, source)]));
  for (const shared of ["README.md", "bridge.js"]) paths.set(shared, join(root, shared));
  if (language === "rust" || language === "swift") paths.set("wasm.js", join(root, "wasm.js"));
  paths.set("LICENSE", join(root, "../LICENSE"));
  const blocks = [];
  for (const path of [...paths.keys()].sort()) {
    const bytes = await readFile(paths.get(path));
    blocks.push(
      header(name + "/" + path, bytes.length),
      bytes,
      Buffer.alloc((512 - (bytes.length % 512)) % 512),
    );
  }
  blocks.push(Buffer.alloc(1024)); // Two end-of-archive blocks.
  const archive = name + ".tgz";
  const bytes = gzipSync(Buffer.concat(blocks), { level: 9 });
  bytes[9] = 255; // Gzip OS field, independent of the build platform.
  await writeFile(join(out, archive), bytes);
  sums.push(createHash("sha256").update(bytes).digest("hex") + "  " + archive);
}
await writeFile(join(out, "SHA256SUMS"), sums.join("\n") + "\n");
