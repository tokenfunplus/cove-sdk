import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
for (const example of ["brief", "translator", "timebox"]) {
  const source = "../examples/js/" + example + "/";
  const html = await readFile(source + "index.html", "utf8");
  for (const mock of [false, true]) {
    const dir = "dist/" + (mock ? (example === "brief" ? "demo" : example + "-demo") : example);
    // Only include the current example's resources in the installable folder.
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    if (!mock) await copyFile(source + "manifest.json", dir + "/manifest.json");
    await copyFile(source + "style.css", dir + "/style.css");
    await writeFile(
      dir + "/index.html",
      mock ? html.replace('<script src="/cove-sdk.js"></script>', "") : html,
    );
    await build({
      entryPoints: [source + (mock ? "demo.ts" : "host.ts")],
      alias: {
        "@tokenfunplus/cove-sdk/mock": resolve("dist/mock.js"),
        "@tokenfunplus/cove-sdk": resolve("dist/index.js"),
      },
      bundle: true,
      format: "iife",
      target: "es2022",
      outfile: dir + "/app.js",
    });
  }
}
