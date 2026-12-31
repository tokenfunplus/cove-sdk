import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const license = await readFile("../LICENSE", "utf8");
// Other build steps own the host script, examples and packed .coveapp files.
// Overwrite package outputs in place. package.json lists each file to ship.
// Node globals are intentionally absent from the browser and host type checks.
for (const config of ["tsconfig.build.json", "tsconfig.desktop.json"]) {
  execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", config], { stdio: "inherit" });
}
await build({
  entryPoints: ["src/desktop.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "es2022",
  outdir: "dist",
});
await build({
  entryPoints: ["src/index.ts", "src/mock.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  outdir: "dist",
});

await writeFile("dist/LICENSE", license);

if (!process.argv.includes("--package-only")) {
  const { name, version } = JSON.parse(await readFile("package.json", "utf8"));
  const header =
    "/*! Generated from tokenfunplus/cove-sdk " + name + "@" + version + ". Do not edit.\n" + license + "*/";
  await mkdir("dist/host", { recursive: true });
  await build({
    entryPoints: ["src/host/index.ts"],
    outfile: "dist/host/cove-sdk.js",
    bundle: true,
    format: "iife",
    target: "es2022",
    platform: "browser",
    banner: { js: header },
  });
  const contract = await readFile("dist/contract.d.ts", "utf8");
  const globalTypes = contract.replace(/^export (?:declare )?/gm, "");
  await writeFile("dist/host/cove-sdk.d.ts", header + "\n" + globalTypes + "declare const cove: CoveSDK;\n");
  const runtime = await readFile("dist/host/cove-sdk.js", "utf8");
  const sdkVersion = runtime.match(/sdkVersion: "([^"]+)"/)?.[1];
  if (!sdkVersion || !runtime.includes("__COVE_HOST_VERSION__")) {
    throw new Error("The host bundle is missing Cove version metadata.");
  }
  const sha256 = {};
  for (const file of ["cove-sdk.js", "cove-sdk.d.ts"]) {
    sha256[file] = createHash("sha256")
      .update(await readFile("dist/host/" + file))
      .digest("hex");
  }
  const manifest = {
    format: "cove.host-sdk/1",
    source: "tokenfunplus/cove-sdk",
    name,
    version,
    sdkVersion,
    sha256,
  };
  await writeFile("dist/host/manifest.json", JSON.stringify(manifest, null, 2) + "\n");
}
