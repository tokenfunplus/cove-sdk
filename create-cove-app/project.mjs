// Copied into each generated project as build.mjs.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { build } from "esbuild";

const [command, ...args] = process.argv.slice(2);
const hostScript = '<script src="/cove-sdk.js"></script>';

async function bundle(entry) {
  const result = await build({
    entryPoints: ["src/" + entry + ".ts"],
    target: "es2022",
    bundle: true,
    format: "iife",
    write: false,
    metafile: true,
  });
  if (
    entry === "host" &&
    Object.keys(result.metafile.inputs).some(path => path.endsWith("/@tokenfunplus/cove-sdk/dist/mock.js"))
  )
    throw new Error("Keep @tokenfunplus/cove-sdk/mock in src/demo.ts.");
  return result.outputFiles[0].contents;
}

async function dev() {
  // Serve only the three preview resources. Reload to pick up edits.
  const server = createServer(async (request, response) => {
    try {
      if (request.headers.host !== "127.0.0.1:" + server.address().port) return response.writeHead(403).end();
      const path = request.url.split("?")[0];
      response.setHeader("Cache-Control", "no-store");
      if (path === "/" || path === "/index.html") {
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        return response.end((await readFile("index.html", "utf8")).replace(hostScript, ""));
      }
      if (path === "/style.css") {
        response.setHeader("Content-Type", "text/css");
        return response.end(await readFile("style.css"));
      }
      if (path === "/app.js") {
        response.setHeader("Content-Type", "text/javascript");
        return response.end(await bundle("demo"));
      }
      response.writeHead(404).end();
    } catch (error) {
      console.error(error.message);
      response.writeHead(500).end("Preview build failed. Check the terminal.");
    }
  });
  server.listen(Number(process.env.PORT || 0), "127.0.0.1", () => {
    console.log("Mock preview at http://127.0.0.1:" + server.address().port + "/");
    console.log("Refresh after edits. Press Ctrl+C to stop.");
  });
}

async function production() {
  const html = await readFile("index.html", "utf8");
  if (!html.includes(hostScript)) throw new Error("Load /cove-sdk.js before app.js in index.html.");
  const script = await bundle("host");
  await rm("dist", { recursive: true, force: true });
  await mkdir("dist");
  await writeFile("dist/app.js", script);
  for (const file of ["manifest.json", "index.html", "style.css"]) await copyFile(file, "dist/" + file);
}

function coveapp(...params) {
  const installed = "/Applications/Cove.app/Contents/MacOS/coveapp";
  const executable = process.env.COVEAPP_BIN || (existsSync(installed) ? installed : "coveapp");
  const result = spawnSync(executable, params, { stdio: "inherit" });
  if (result.error?.code === "ENOENT")
    throw new Error("Install Cove or set COVEAPP_BIN to the coveapp executable.");
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("coveapp " + params[0] + " did not complete.");
}

async function pack() {
  coveapp("validate", "dist");
  const { app } = JSON.parse(await readFile("dist/manifest.json", "utf8"));
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(app)) throw new Error("Invalid app ID.");
  const temp = await mkdtemp(".cove-pack-");
  const archive = app + ".coveapp";
  try {
    const staged = join(temp, archive);
    coveapp("pack", "dist", staged);
    coveapp("validate", staged);
    await rename(staged, archive);
    console.log("Created", archive);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

try {
  if (command === "dev") await dev();
  else if (command === "build") await production();
  else if (command === "pack") await pack();
  else if (command === "preview") coveapp("dev", "dist", ...(args.length ? args : ["--simulate"]));
  else throw new Error("Choose dev, build, preview or pack.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
