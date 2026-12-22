import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("./", import.meta.url)));
const {
  name: sdkName,
  version,
  devDependencies: { esbuild, typescript },
} = JSON.parse(await readFile("../js/package.json", "utf8"));
await rm("dist", { recursive: true, force: true });
await mkdir("dist");
await copyFile("../LICENSE", "dist/LICENSE");
const tarball = sdkName.replace(/^@/, "").replace("/", "-") + "-" + version + ".tgz";
if (process.argv[2]) {
  // The release pipeline supplies the exact tarball it already tested.
  await copyFile(process.argv[2], "dist/" + tarball);
} else {
  execFileSync("npm", ["pack", "--offline", "--pack-destination", resolve("dist")], { cwd: "../js" });
}
const templates = ["translator", "brief"];
for (const name of templates) {
  await mkdir("dist/" + name);
  for (const file of ["manifest.json", "index.html", "style.css", "host.ts", "app.ts", "demo.ts"]) {
    await copyFile("../examples/js/" + name + "/" + file, "dist/" + name + "/" + file);
  }
}
await writeFile("dist/starter.json", JSON.stringify({ templates, tarball, esbuild, typescript }) + "\n");
