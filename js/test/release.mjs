// Run after release:prepare, including on PRs that do not create a GitHub draft.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";

test("the release contains all seven tested SDKs, both npm packages and checked host assets", async () => {
  const release = new URL("../dist/release/", import.meta.url);
  const read = name => readFile(new URL(name, release));
  const { version } = JSON.parse(await read("manifest.json"));
  const languages = ["java", "kotlin", "go", "swift", "python", "rust", "dart"];
  const expected = [
    "manifest.json",
    "cove-sdk.js",
    "cove-sdk.d.ts",
    "tokenfunplus-cove-sdk-" + version + ".tgz",
    "tokenfunplus-create-cove-app-" + version + ".tgz",
    ...languages.map(name => "cove-sdk-" + name + ".tgz"),
  ];
  assert.deepEqual((await readdir(release)).sort(), [...expected, "SHA256SUMS"].sort());
  const sums = [];
  for (const name of expected) {
    const bytes = await read(name);
    sums.push(createHash("sha256").update(bytes).digest("hex") + "  " + name);
    if (name.startsWith("cove-sdk-"))
      assert.deepEqual(bytes, await readFile(new URL("../../bindings/dist/" + name, import.meta.url)));
  }
  assert.deepEqual((await read("SHA256SUMS")).toString().trimEnd().split("\n").sort(), sums.sort());
});
