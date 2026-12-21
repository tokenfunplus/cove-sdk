import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFile, readdir } from "node:fs/promises";
import vm from "node:vm";

const dist = new URL("../dist/", import.meta.url);
const read = path => readFile(new URL(path, dist), "utf8");

test("Mini App uses the supplied SDK and never silently falls back to a mock", async () => {
  const resources = await readdir(new URL("brief/", dist));
  assert.deepEqual(resources.sort(), ["app.js", "index.html", "manifest.json", "style.css"]);
  const html = await read("brief/index.html");
  assert.match(html, /<script src="\/cove-sdk.js"><\/script>/);
  const source = await read("brief/app.js");
  assert.doesNotMatch(source, /postMessage|sdk-ready|Mock method|sample notes/);
  const status = {};
  vm.runInNewContext(source, { document: { querySelector: () => status }, window: {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(status.textContent, /Load .*cove-sdk/);
});

test("standalone demo summarizes a sample and uses the reviewed edit when adding to the draft", async () => {
  assert.doesNotMatch(await read("demo/index.html"), /cove-sdk\.js/);
  const elements = new Map();
  const document = {
    querySelector(key) {
      if (!elements.has(key))
        elements.set(key, {
          value: "",
          textContent: "",
          dispatchEvent(event) {
            this["on" + event.type]?.(event);
          },
        });
      return elements.get(key);
    },
  };
  vm.runInNewContext(await read("demo/app.js"), { document, Event });
  await new Promise(resolve => setImmediate(resolve));
  const node = document.querySelector;
  assert.equal(node("#generate").disabled, true);
  node("#sample").onclick();
  assert.equal(node("#generate").disabled, false);
  await node("#generate").onclick();
  assert.equal(node("#result").value.split("\n").length, 3);
  node("#result").value = "Edited summary";
  await node("#draft").onclick();
  assert.equal(node("pre").textContent.trim(), "Edited summary");
});
