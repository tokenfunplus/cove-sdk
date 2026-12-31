import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { languages } from "../../bindings/contract.mjs";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const pkg = JSON.parse(await readFile("package.json", "utf8"));
const creator = "../create-cove-app";
const starter = JSON.parse(await readFile(creator + "/package.json", "utf8"));
assert.equal(pkg.name, "@tokenfunplus/cove-sdk");
assert.equal(starter.name, "@tokenfunplus/create-cove-app");
assert.equal(starter.version, pkg.version);
for (const manifest of [pkg, starter]) assert.equal(manifest.publishConfig?.access, "public");
const tag = "js-v" + pkg.version;
if (process.env.SDK_RELEASE_TAG && process.env.SDK_RELEASE_TAG !== tag) {
  throw new Error("Expected the release tag " + tag);
}
const host = JSON.parse(await readFile("dist/host/manifest.json", "utf8"));
assert.equal(host.version, pkg.version);
assert.equal(host.name, pkg.name);
const sha256 = async path =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
const stage = await mkdtemp(resolve("dist/.release-"));
const consumer = await mkdtemp(join(tmpdir(), "cove-consumer-"));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_/i.test(key)));
function npm(cwd, ...args) {
  return execFileSync("npm", [...args, "--offline", "--no-audit", "--no-fund"], {
    cwd,
    env,
    encoding: "utf8",
  });
}
function checkPublish(archive, manifest) {
  assert.equal(archive.name, manifest.name);
  assert.equal(archive.version, manifest.version);
  npm(
    consumer,
    "publish",
    join(stage, archive.filename),
    "--dry-run",
    "--ignore-scripts",
    "--access=public",
    "--registry=http://127.0.0.1:9",
    "--silent",
  );
}
try {
  const [pack] = JSON.parse(
    npm(".", "pack", "--json", "--foreground-scripts=false", "--pack-destination", stage),
  );
  checkPublish(pack, pkg);
  const tarball = join(stage, pack.filename);

  // No aliases, symlinks, workspace dependencies or source tree in the consumer.
  await writeFile(join(consumer, "package.json"), JSON.stringify({ private: true, type: "module" }));
  npm(consumer, "install", "--ignore-scripts", tarball);
  await cp("../examples/js/brief", join(consumer, "src"), { recursive: true });
  await copyFile("test/desktop-consumer.ts", join(consumer, "src/desktop-consumer.ts"));
  execFileSync(
    process.execPath,
    [
      resolve("node_modules/typescript/bin/tsc"),
      "--strict",
      "--noEmit",
      "--module",
      "NodeNext",
      "--target",
      "ES2022",
      "src/host.ts",
      "src/demo.ts",
      "src/desktop-consumer.ts",
    ],
    { cwd: consumer, stdio: "inherit" },
  );
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'import { Cove } from "@tokenfunplus/cove-sdk/desktop"; if (typeof Cove.connect !== "function") throw new Error("Missing desktop client.");' +
        'import { createMockCove } from "@tokenfunplus/cove-sdk/mock"; await createMockCove().ready;',
    ],
    { cwd: consumer },
  );
  const app = resolve("dist/consumer/brief");
  await rm(app, { recursive: true, force: true });
  await mkdir(app, { recursive: true });
  for (const file of ["manifest.json", "style.css", "index.html"]) {
    await copyFile(join(consumer, "src", file), join(app, file));
  }
  const { metafile } = await build({
    absWorkingDir: consumer,
    entryPoints: ["src/host.ts"],
    bundle: true,
    metafile: true,
    format: "iife",
    target: "es2022",
    outfile: join(app, "app.js"),
  });
  const modules = Object.keys(metafile.inputs).filter(path => path.startsWith("node_modules/"));
  assert.deepEqual(modules, ["node_modules/@tokenfunplus/cove-sdk/dist/index.js"]);
  assert.doesNotMatch(await readFile(join(app, "app.js"), "utf8"), /postMessage|sdk-ready/);
  execFileSync(process.execPath, [creator + "/prepare.mjs", tarball], { stdio: "inherit" });
  const [cli] = JSON.parse(npm(creator, "pack", "--ignore-scripts", "--json", "--pack-destination", stage));
  checkPublish(cli, starter);
  assert.ok(cli.files.some(file => file.path === "dist/" + pack.filename));
  const assets = ["manifest.json", "cove-sdk.d.ts", "cove-sdk.js"];
  // Stage only the named archives, never unrelated files in a local dist directory.
  execFileSync(process.execPath, ["../bindings/package.mjs"], { stdio: "inherit" });
  const archives = Object.keys(languages).map(language => "cove-sdk-" + language + ".tgz");
  for (const name of archives) await copyFile(join("../bindings/dist", name), join(stage, name));
  const files = [pack.filename, cli.filename, ...assets, ...archives];
  for (const name of assets) {
    const target = join(stage, name);
    await copyFile("dist/host/" + name, target);
    if (name !== "manifest.json") assert.equal(await sha256(target), host.sha256[name]);
  }
  const sums = await Promise.all(files.map(async name => (await sha256(join(stage, name))) + "  " + name));
  await writeFile(join(stage, "SHA256SUMS"), sums.join("\n") + "\n");
  await rm("dist/release", { recursive: true, force: true });
  await rename(stage, "dist/release");
  console.log("Verified isolated install, types, bundle and both public publish dry runs for", tag);
  console.log(sums.join("\n"));
} finally {
  await rm(stage, { recursive: true, force: true });
  await rm(consumer, { recursive: true, force: true });
}
