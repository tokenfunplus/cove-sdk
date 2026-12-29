// Only ship the binding and its runtime dependencies, never the compiler or test projects.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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
const sums = [];
const stage = await mkdtemp(join(tmpdir(), "sdk-package-"));
try {
  await mkdir(out, { recursive: true });
  for (const [language, sources] of Object.entries(files)) {
    const name = "cove-sdk-" + language;
    const dir = join(stage, name);
    await mkdir(dir);
    for (const source of sources) await cp(join(root, language, source), join(dir, source));
    for (const shared of ["README.md", "bridge.js"]) await cp(join(root, shared), join(dir, shared));
    if (language === "rust" || language === "swift") await cp(join(root, "wasm.js"), join(dir, "wasm.js"));
    await cp(join(root, "../LICENSE"), join(dir, "LICENSE"));
    const archive = name + ".tgz";
    const target = join(out, archive);
    execFileSync("tar", ["-czf", target, "-C", stage, name], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    const digest = createHash("sha256")
      .update(await readFile(target))
      .digest("hex");
    sums.push(digest + "  " + archive);
  }
  await writeFile(join(out, "SHA256SUMS"), sums.join("\n") + "\n");
} finally {
  await rm(stage, { recursive: true, force: true });
}
