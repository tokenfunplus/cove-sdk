import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const {
  COVEAPP_BIN: cli,
  COVE_BROWSER_BIN: executablePath,
  COVE_MODEL_ENDPOINT: endpoint,
  COVE_MODEL_ID: model,
} = process.env;
if (!cli || !executablePath || !isAbsolute(cli) || !isAbsolute(executablePath))
  throw new Error("Set COVEAPP_BIN and COVE_BROWSER_BIN to absolute executable paths.");
if (model && !endpoint) throw new Error("A model ID requires COVE_MODEL_ENDPOINT.");
const app = resolve("dist/consumer/brief");
const archive = resolve("dist/consumer/brief.coveapp");
const manifest = JSON.parse(await readFile("dist/release/manifest.json", "utf8"));
const temp = await mkdtemp(join(tmpdir(), "cove-sdk-preview-"));
const descriptor = join(temp, "launch.json");
const env = { ...process.env, COVE_DATA_DIR: join(temp, "data") };
let preview, browser;
let step = "validate and pack";
try {
  const run = (...args) => execFileSync(cli, args, { env, stdio: "pipe" });
  run("validate", app);
  await rm(archive, { force: true });
  run("pack", app, archive);
  run("validate", archive);
  console.log("Validated the npm consumer folder and its .coveapp archive.");
  const mode = endpoint
    ? ["--model-endpoint", endpoint, ...(model ? ["--model-id", model] : [])]
    : ["--simulate"];
  step = "launch the preview with the selected model";
  preview = spawn(
    cli,
    ["dev", app, "--no-open", "--launch-file", descriptor, "--data-dir", join(temp, "preview"), ...mode],
    { env, stdio: "ignore" },
  );
  let launch;
  for (let i = 0; i < 300 && preview.exitCode === null; i++) {
    try {
      launch = JSON.parse(await readFile(descriptor, "utf8"));
      break;
    } catch (error) {
      if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
      await delay(100);
    }
  }
  assert.ok(launch?.url);
  step = "connect to the sandbox and check the host API";
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.name));
  await page.goto(launch.url);
  const frame = page.frameLocator("iframe");
  await frame.getByText("Check the summary before sharing.").waitFor();
  const version = await frame.locator("#notes").evaluate(() => window.cove.sdkVersion);
  assert.equal(version, manifest.sdkVersion);
  assert.equal(await frame.locator("#generate").isDisabled(), true);
  step = "generate a summary";
  const notes =
    "Project Orchid will launch on Friday. Maya owns the release. The team will test offline mode on Thursday.";
  await frame.locator("#notes").fill(notes);
  await frame.locator("#generate").click();
  await frame.getByText("Ready to review.", { exact: true }).waitFor({ timeout: 120000 });
  const summary = await frame.locator("#result").inputValue();
  assert.ok(summary.trim() && summary !== notes);
  assert.equal(summary.includes("SIMULATED RESPONSE"), !endpoint);
  if (endpoint) assert.match(summary, /Orchid|Friday|Maya|Thursday|offline/i);
  console.log(
    "Host SDK",
    version,
    "returned",
    summary.length,
    "characters via",
    endpoint ? "local inference." : "simulation.",
  );
  step = "edit and add the result to the preview draft";
  const edit = "Reviewed by the author.\n" + summary;
  await frame.locator("#result").fill(edit);
  await frame.locator("#draft").click();
  await frame.getByText("Added to the draft. Review it in Chat before sending.").waitFor();
  assert.ok((await page.locator("#draft").inputValue()).endsWith(edit));
  assert.deepEqual(errors, []);
  console.log("Verified the edited text in the preview draft. No message was sent.");
} catch {
  // Playwright errors can include the private launch URL.
  throw new Error("Preview failed at step: " + step);
} finally {
  await browser?.close();
  if (preview?.pid && preview.exitCode === null && !preview.signalCode) {
    const done = once(preview, "exit");
    preview.kill();
    const deadline = setTimeout(() => preview.kill("SIGKILL"), 3000);
    await done;
    clearTimeout(deadline);
  }
  await rm(temp, { recursive: true, force: true });
}
