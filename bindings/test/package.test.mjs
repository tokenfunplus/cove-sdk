import assert from "node:assert/strict";
import childProcess, { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compile } from "./compile.mjs";

const bindings = fileURLToPath(new URL("../", import.meta.url));
async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), "sdk-package-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("seven SDK archives reproduce across checkouts with different times and modes", async t => {
  const root = await workspace(t);
  const files = {
    java: ["Cove.java"],
    kotlin: ["Cove.kt"],
    go: ["go.mod", "cove/cove.go", "go.js"],
    swift: ["Cove.swift", "wasm.js"],
    python: ["cove.py", "python.js"],
    rust: ["cove.rs", "wasm.js"],
    dart: ["cove.dart"],
  };
  async function build(dir, mode, mtime) {
    const target = join(root, dir, "bindings");
    await cp(bindings, target, { recursive: true, filter: src => src !== join(bindings, "dist") });
    await cp(join(bindings, "../LICENSE"), join(root, dir, "LICENSE"));
    const bridge = join(target, "bridge.js");
    await chmod(bridge, mode);
    await utimes(bridge, mtime, mtime);
    execFileSync(process.execPath, [join(target, "package.mjs")], { cwd: root });
    return join(target, "dist");
  }
  const a = await build("one", 0o600, 1);
  const b = await build("two", 0o755, 1700000000);
  const sums = [];
  for (const [language, sources] of Object.entries(files)) {
    const name = "cove-sdk-" + language;
    const archive = name + ".tgz";
    const bytes = await readFile(join(a, archive));
    assert.ok(bytes.equals(await readFile(join(b, archive))), "Archive changed: " + name);
    sums.push(createHash("sha256").update(bytes).digest("hex") + "  " + archive);
    const list = execFileSync("tar", ["-tzf", join(a, archive)], { encoding: "utf8" })
      .trim()
      .split("\n");
    const expected = [...sources, "LICENSE", "README.md", "bridge.js"].sort();
    assert.deepEqual(
      list,
      expected.map(file => name + "/" + file),
    );
    execFileSync("tar", ["-xzf", join(a, archive), "-C", root]);
    for (const file of expected) {
      const origin =
        file === "LICENSE" ? ".." : ["README.md", "bridge.js", "wasm.js"].includes(file) ? "" : language;
      assert.deepEqual(
        await readFile(join(root, name, file)),
        await readFile(join(bindings, origin, file)),
        file,
      );
    }
  }
  for (const path of [a, b])
    assert.equal(await readFile(join(path, "SHA256SUMS"), "utf8"), sums.join("\n") + "\n");
});

test("Python and Dart copy only documented script assets into the App", async t => {
  const root = await workspace(t);
  // Simulate extra compiler output, including metadata absent in some tool versions.
  t.mock.method(childProcess, "execFileSync", (tool, args, { cwd }) => {
    const output = flag => resolve(cwd, args[args.indexOf(flag) + 1]);
    if (tool === "transcrypt") {
      const dir = output("-od");
      mkdirSync(join(dir, "lib"), { recursive: true });
      for (const name of ["main.js", "cove.js", "lib/util.js", "main.project", "lib/util.js.map"]) {
        writeFileSync(join(dir, name), "");
      }
    } else {
      assert.equal(tool, "dart");
      for (const suffix of ["", ".deps", ".map"]) writeFileSync(output("-o") + suffix, "");
    }
    return "";
  });
  for (const [language, expected] of Object.entries({
    python: ["app.js", "python/cove.js", "python/lib/util.js", "python/main.js"],
    dart: ["app.js"],
  })) {
    const work = join(root, language);
    const web = join(root, language + "-app");
    await mkdir(work);
    await mkdir(web);
    await compile(language, work, web);
    const assets = (await readdir(web, { recursive: true, withFileTypes: true }))
      .filter(f => f.isFile())
      .map(f => relative(web, join(f.parentPath, f.name)))
      .sort();
    assert.deepEqual(assets, expected);
  }
});
