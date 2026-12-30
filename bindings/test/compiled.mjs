// Compile consumers of each extracted SDK, then run them with the built JS
// host in an opaque iframe. Only the parent's RPC responses are simulated.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "./compile.mjs";
import { conformance, prepare, stubSource } from "./conformance.mjs";

const bindings = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(new URL("../../js/package.json", import.meta.url));
const { chromium } = require("playwright-core");
const sdk = await readFile(new URL("../../js/dist/host/cove-sdk.js", import.meta.url), "utf8");
const languages = ["java", "kotlin", "go", "swift", "python", "rust", "dart"];
const selected = process.argv.length > 2 ? process.argv.slice(2) : languages;
for (const language of selected) assert.ok(languages.includes(language), "Unknown SDK: " + language);

async function exercise(browser, language, web) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const assets = new Map();
  for (const entry of await readdir(web, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    let name = file.slice(web.length);
    assert.match(name, /\.(js|wasm)$/, "Unexpected compiler output in App: " + name);
    let body = await readFile(file);
    if (name.endsWith(".wasm")) {
      name += "?cove-bytes";
      body = "export default '" + body.toString("base64") + "';";
    }
    assets.set(name, body);
  }
  const wasm = assets.has("/app.wasm?cove-bytes");
  assert.equal(wasm, ["go", "swift", "rust"].includes(language));
  const origin = "https://cove.test";
  const policy =
    "default-src 'none'; script-src " + origin + (wasm ? " 'wasm-unsafe-eval'" : "") + "; connect-src 'none'";
  assets.set("/cove-sdk.js", sdk.replaceAll("__COVE_HOST_VERSION__", "test-host"));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<iframe sandbox="allow-scripts" src="/app"></iframe>',
      });
    if (url.pathname === "/app")
      return route.fulfill({
        contentType: "text/html",
        headers: { "Content-Security-Policy": policy },
        body: '<script src="/cove-sdk.js"></script><script src="/bridge.js"></script><script src="/app.js"></script>',
      });
    const body = assets.get(url.pathname + url.search);
    if (!body) return route.abort();
    return route.fulfill({
      contentType: "text/javascript",
      headers: { "Access-Control-Allow-Origin": "*" },
      body,
    });
  });
  await page.addInitScript(() => {
    if (window !== top) return;
    window.calls = [];
    let denied = false;
    addEventListener("message", ({ source, data }) => {
      if (source !== document.querySelector("iframe")?.contentWindow || data?.namespace !== "cove-spike")
        return;
      const reply = message => source.postMessage({ namespace: "cove-spike", ...message }, "*");
      if (data.type === "sdk-ready") {
        reply({
          type: "host-context",
          value: { surface: "page", methods: ["sql.query", "ai.generate", "files.open", "images.generate"] },
        });
        reply({ type: "theme", value: "light" });
      }
      if (data.type !== "request") return;
      const { method, params, id } = data;
      window.calls.push({ method, params });
      let value;
      if (method === "sql.query") value = { rows: [{ message: params.statement.params[0] }] };
      else if (method === "files.open" || method === "images.generate") value = null;
      else if (method === "ai.generate" && denied) value = "Reply from the test host.";
      else {
        denied = true;
        return reply({ type: "response", id, error: "Not allowed", code: "permission_denied" });
      }
      reply({ type: "response", id, value });
    });
  });
  try {
    await page.goto(origin);
    const frame = page.frameLocator("iframe").locator("body");
    const run = input =>
      frame.evaluate(
        async (_, text) => {
          if (globalThis.origin !== "null") throw new Error("Expected an isolated App");
          try {
            return { value: JSON.parse(await CoveBridge.run(text)) };
          } catch (error) {
            return { code: error.code, message: error.message };
          }
        },
        input,
        { timeout: 20000 },
      );
    const sample = "Cove \\ ' \" \u4e16\u754c \u{1f30a}";
    assert.deepEqual(await run(sample), { value: [{ message: sample }] });
    assert.deepEqual(await run("model"), { code: "permission_denied", message: "Not allowed" });
    assert.deepEqual(await run("model"), { value: "Reply from the test host." });
    assert.deepEqual(await run(""), { value: [{ message: "" }] });
    const sql = text => ({
      method: "sql.query",
      params: { statement: { sql: "SELECT ? AS message", params: [text] } },
    });
    const model = { method: "ai.generate", params: { prompt: "model" } };
    const expected = [sql(sample), model, model, sql("")];
    if (language === "java") {
      assert.deepEqual(await run("pick-file"), { value: null });
      assert.deepEqual(await run("pick-image"), { value: null });
      expected.push(
        { method: "files.open", params: {} },
        { method: "images.generate", params: { prompt: "test" } },
      );
    }
    assert.deepEqual(await page.evaluate(() => window.calls), expected);
    assets.set("/cove-sdk.js", stubSource);
    await page.reload();
    await conformance(language, frame, run);
    if (language === "python") {
      // SQL aliases and nested action input can shadow Transcrypt's dictionary methods.
      const row = {
        hasOwnProperty: 1,
        py_get: 2,
        py_items: 3,
        constructor: 4,
        __class__: 5,
        ["__proto__"]: 6,
        length: 99,
      };
      const expectedRow = [row, Object.entries(row), Object.keys(row), Object.values(row)];
      // Use JSON across the Playwright boundary to retain an own "__proto__" property.
      const [result, nested] = await frame.evaluate(
        async (_, json) => {
          const rows = [JSON.parse(json)];
          cove.sql.query = async () => rows;
          return [await CoveBridge.run("column-names"), JSON.stringify(await globalThis.echo({ rows }))];
        },
        JSON.stringify(row),
        { timeout: 20000 },
      );
      assert.deepEqual(JSON.parse(result), expectedRow);
      assert.deepEqual(JSON.parse(nested), expectedRow);
    }
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

// Finish the synchronous compiler work before opening the browser so it
// stays responsive and only runs for the duration of the actual checks.
const temp = await mkdtemp(join(tmpdir(), "cove-binding-"));
try {
  for (const language of selected) {
    console.log("Compiling", language);
    const name = "cove-sdk-" + language;
    execFileSync("tar", ["-xzf", join(bindings, "dist", name + ".tgz"), "-C", temp]);
    const project = join(temp, language + "-project");
    const web = join(temp, language);
    const source = join(temp, name);
    await mkdir(project);
    await mkdir(web);
    await cp(join(source, "bridge.js"), join(web, "bridge.js"));
    await compile(language, project, web, source, prepare);
    await rm(project, { recursive: true, force: true });
  }
  const browser = await chromium.launch({ executablePath: process.env.COVE_BROWSER_BIN, headless: true });
  try {
    for (const language of selected) {
      await exercise(browser, language, join(temp, language));
      console.log("PASS", language, "compiled SDK, SQL, model denial and retry");
    }
  } finally {
    await browser.close();
  }
} finally {
  await rm(temp, { recursive: true, force: true });
}
