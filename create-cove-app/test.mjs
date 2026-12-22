import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const { version } = JSON.parse(await readFile(new URL("package.json", import.meta.url)));
const release = fileURLToPath(new URL("../js/dist/release/", import.meta.url));
const stage = await mkdtemp(join(tmpdir(), "cove-starter-"));
const tools = join(stage, "tools");
const env = { ...process.env, COVE_DATA_DIR: join(stage, "data"), PORT: "0" };
const run = (cwd, file, ...args) =>
  execFileSync(file, args, { cwd, env, encoding: "utf8", stdio: "pipe", timeout: 120000 });
const create = (...args) => run(stage, join(tools, "node_modules/.bin/create-cove-app"), ...args);

test("packed CLI creates self-contained Mini Apps", async t => {
  t.after(() => rm(stage, { recursive: true, force: true }));
  await mkdir(tools);
  await writeFile(join(tools, "package.json"), '{"private":true}');
  run(
    tools,
    "npm",
    "install",
    "--offline",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    join(release, "tokenfunplus-create-cove-app-" + version + ".tgz"),
  );
  assert.equal(create("--version").trim(), version);
  assert.match(create("--help"), /--template/);

  await t.test("rejects invalid input and never modifies existing destinations", async () => {
    assert.throws(() => create("My_App"), /Invalid directory name/);
    assert.throws(() => create("test", "--template", "../brief"), /Unknown template/);
    assert.throws(() => create("test", "--publisher", "invalid.user"), /Invalid publisher/);
    assert.throws(() => create("test", "unexpected"), /Usage/);
    await symlink(tools, join(stage, "alias"), "dir");
    assert.throws(() => create("alias"), /already exists/);
    const original = await readFile(join(tools, "package.json"), "utf8");
    assert.throws(() => create("tools"), /already exists/);
    assert.equal(await readFile(join(tools, "package.json"), "utf8"), original);
  });

  for (const name of ["translator", "brief"]) {
    await t.test(name + " installs, previews and builds without the source checkout", async t => {
      const project = "my-" + name;
      const cwd = join(stage, project);
      const read = file => readFile(join(cwd, file), "utf8");
      const npm = (...args) => run(cwd, "npm", ...args);
      if (name === "brief") {
        create(project, "--template", name, "--publisher", "example", "--no-install");
        assert.ok(!(await readdir(cwd)).includes("node_modules"));
        npm("install", "--no-audit", "--no-fund", "--ignore-scripts");
      } else create(project);
      const manifest = JSON.parse(await read("manifest.json"));
      assert.equal(manifest.app, project);
      assert.equal(manifest.publisher, name === "brief" ? "example" : "local");
      assert.match(await read("index.html"), new RegExp("<title>" + manifest.name + "</title>"));
      const archive = "tokenfunplus-cove-sdk-" + version + ".tgz";
      assert.deepEqual(await readFile(join(cwd, "vendor", archive)), await readFile(join(release, archive)));
      const server = spawn(process.execPath, ["build.mjs", "dev"], {
        cwd,
        env,
        stdio: ["ignore", "pipe", "inherit"],
      });
      t.after(async () => {
        if (server.exitCode !== null || server.signalCode) return;
        const stopped = once(server, "exit");
        server.kill();
        await stopped;
      });
      const [ready] = await once(server.stdout, "data", { signal: AbortSignal.timeout(10000) });
      const url = ready.toString().match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
      assert.ok(url);
      const get = async path => {
        const response = await fetch(url + path);
        assert.equal(response.status, 200);
        return response.text();
      };
      assert.doesNotMatch(await get(""), /cove-sdk\.js/);
      assert.match(await get("app.js"), /Mock preview/);
      assert.equal((await fetch(url + "package.json")).status, 404);
      await writeFile(join(cwd, "style.css"), "body { color: red }");
      assert.match(await get("style.css"), /red/);
      npm("run", "build");
      assert.deepEqual((await readdir(join(cwd, "dist"))).sort(), [
        "app.js",
        "index.html",
        "manifest.json",
        "style.css",
      ]);
      assert.match(await read("dist/index.html"), /src="\/cove-sdk\.js"/);
      assert.doesNotMatch(await read("dist/app.js"), /Mock preview|sdk-ready|postMessage/);
      if (process.env.COVEAPP_BIN) {
        npm("run", "pack");
        npm("run", "pack");
        run(cwd, process.env.COVEAPP_BIN, "validate", project + ".coveapp");
      }
      await writeFile(join(cwd, "src/host.ts"), 'import "./demo.js";');
      assert.throws(
        () => run(cwd, process.execPath, "build.mjs", "build"),
        /Keep @tokenfunplus\/cove-sdk\/mock/,
      );
    });
  }
});
