#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const help = `Usage: create-cove-app <directory> [options]

  --template <name>    translator (default) or brief
  --publisher <id>     Publisher in manifest.json (default: local)
  --no-install         Generate files without running npm install
  -h, --help           Show this help
  -v, --version        Print the CLI version

The directory must be new. Its name and publisher must start with a lowercase
letter and contain up to 64 lowercase letters, digits or hyphens.`;

function checkID(value, label) {
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(value)) {
    throw new Error(
      "Invalid " + label + ". Use 1 to 64 lowercase letters, digits or hyphens starting with a letter.",
    );
  }
}
const asset = name => new URL("./dist/" + name, import.meta.url);
const json = value => JSON.stringify(value, null, 2) + "\n";
async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      template: { type: "string", default: "translator" },
      publisher: { type: "string", default: "local" },
      "no-install": { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  if (values.help) return console.log(help);
  if (values.version)
    return console.log(JSON.parse(await readFile(new URL("./package.json", import.meta.url))).version);
  if (positionals.length !== 1 || !positionals[0]) throw new Error(help);

  const root = resolve(positionals[0]);
  const app = basename(root);
  const { template, publisher } = values;
  checkID(app, "directory name");
  checkID(publisher, "publisher");
  const config = await readFile(asset("starter.json"), "utf8").catch(error => {
    if (error.code === "ENOENT")
      throw new Error("Missing starter assets. Run make release in the SDK checkout.");
    throw error;
  });
  const { templates, tarball, esbuild, typescript } = JSON.parse(config);
  if (!templates.includes(template))
    throw new Error("Unknown template. Choose " + templates.join(" or ") + ".");
  const source = file => asset(template + "/" + file);
  const manifest = JSON.parse(await readFile(source("manifest.json"), "utf8"));
  const title = app.replaceAll("-", " ").replace(/\b[a-z]/g, letter => letter.toUpperCase());
  const html = (await readFile(source("index.html"), "utf8")).replaceAll(
    ">" + manifest.name + "<",
    ">" + title + "<",
  );

  // Exclusive directory creation also rejects files and symlinks at the target.
  try {
    await mkdir(root);
  } catch (error) {
    if (error.code === "EEXIST") throw new Error("Destination already exists. Choose a new directory.");
    throw error;
  }
  const write = (name, contents) => writeFile(join(root, name), contents, { flag: "wx" });
  await mkdir(join(root, "src"));
  await mkdir(join(root, "vendor"));
  for (const file of ["host.ts", "app.ts", "demo.ts"]) await copyFile(source(file), join(root, "src", file));
  await copyFile(source("style.css"), join(root, "style.css"));
  await copyFile(new URL("./project.mjs", import.meta.url), join(root, "build.mjs"));
  await copyFile(asset(tarball), join(root, "vendor", tarball));
  await copyFile(asset("LICENSE"), join(root, "LICENSE"));
  await write("index.html", html);
  await write("manifest.json", json({ ...manifest, publisher, app, name: title }));
  await write(".gitignore", "node_modules/\ndist/\n*.coveapp\n");
  await write(
    "tsconfig.json",
    json({
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
        strict: true,
        noEmit: true,
        types: [],
      },
      include: ["src"],
    }),
  );
  await write(
    "package.json",
    json({
      name: app,
      private: true,
      type: "module",
      scripts: {
        dev: "node build.mjs dev",
        check: "tsc --noEmit",
        build: "tsc --noEmit && node build.mjs build",
        preview: "npm run build && node build.mjs preview",
        pack: "npm run build && node build.mjs pack",
      },
      dependencies: { "@tokenfunplus/cove-sdk": "file:vendor/" + tarball },
      devDependencies: { esbuild, typescript },
    }),
  );
  console.log("Created", publisher + "/" + app, "from", template, "in", root);
  if (!values["no-install"]) {
    try {
      execFileSync("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts"], {
        cwd: root,
        stdio: "inherit",
      });
    } catch {
      throw new Error("Files were created. Run npm install inside the new project to retry.");
    }
  }
  console.log("Next steps in the new directory");
  if (values["no-install"]) console.log("  npm install");
  console.log("  npm run dev      Start the browser mock");
  console.log("  npm run preview  Open the Cove sandbox");
  console.log("  npm run pack     Validate and create a .coveapp");
}
main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
