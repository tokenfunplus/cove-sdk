import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("a mismatched release tag fails before packing", () => {
  const script = fileURLToPath(new URL("../scripts/release.mjs", import.meta.url));
  assert.throws(
    () =>
      execFileSync(process.execPath, [script], {
        env: { ...process.env, SDK_RELEASE_TAG: "js-vinvalid" },
        stdio: "pipe",
      }),
    /Expected the release tag js-v/,
  );
});

test("clean typecheck and npm pack preserve sibling outputs and only ship SDK files", async t => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const stage = await mkdtemp(join(tmpdir(), "cove-pack-"));
  t.after(() => rm(stage, { recursive: true, force: true }));
  const cwd = join(stage, "js");
  await mkdir(cwd);
  await cp(join(root, "../LICENSE"), join(stage, "LICENSE"));
  for (const path of [
    "src",
    "scripts",
    "package.json",
    "tsconfig.json",
    "tsconfig.build.json",
    "tsconfig.desktop.json",
    "README.md",
    "API.md",
  ]) {
    await cp(join(root, path), join(cwd, path), { recursive: true });
  }
  await symlink(join(root, "node_modules"), join(cwd, "node_modules"), "junction");

  // Keep pnpm-specific options out of the independent npm consumer.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_/i.test(key)));
  const npm = (...args) => execFileSync("npm", args, { cwd, env, encoding: "utf8" });
  npm("run", "typecheck", "--offline");
  const preserved = [
    "host/cove-sdk.js",
    "host/cove-sdk.d.ts",
    "demo/index.html",
    "brief/app.js",
    "brief.coveapp",
    "index.old.js",
  ];
  for (const path of preserved) {
    const file = join(cwd, "dist", path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, path);
  }
  const [pack] = JSON.parse(npm("pack", "--offline", "--json", "--foreground-scripts=false"));
  assert.deepEqual(pack.files.map(file => file.path).sort(), [
    "API.md",
    "README.md",
    "dist/LICENSE",
    "dist/contract.d.ts",
    "dist/desktop-error.d.ts",
    "dist/desktop-mac.d.ts",
    "dist/desktop.d.ts",
    "dist/desktop.js",
    "dist/index.d.ts",
    "dist/index.js",
    "dist/methods.d.ts",
    "dist/mock.d.ts",
    "dist/mock.js",
    "package.json",
  ]);
  for (const path of preserved) {
    assert.equal(await readFile(join(cwd, "dist", path), "utf8"), path);
  }
});
