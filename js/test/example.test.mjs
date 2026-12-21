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

async function loadDemo(name) {
  assert.doesNotMatch(await read(name + "/index.html"), /cove-sdk\.js/);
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
  vm.runInNewContext(await read(name + "/app.js"), { document, Event });
  await new Promise(resolve => setImmediate(resolve));
  return document.querySelector;
}

test("standalone demo summarizes a sample and uses the reviewed edit when adding to the draft", async () => {
  const node = await loadDemo("demo");
  assert.equal(node("#generate").disabled, true);
  node("#sample").onclick();
  assert.equal(node("#generate").disabled, false);
  await node("#generate").onclick();
  assert.equal(node("#result").value.split("\n").length, 3);
  node("#result").value = "Edited summary";
  await node("#draft").onclick();
  assert.equal(node("pre").textContent.trim(), "Edited summary");
});

test("translator mock handles samples only and never ships with the hosted example", async () => {
  const node = await loadDemo("translator-demo");
  assert.equal(node("#translate").disabled, true);
  node("#language").value = "French";
  node("#sample").onclick();
  await node("#translate").onclick();
  assert.match(node("#result").value, /gare/);
  node("#source").value = "Other text";
  node("#source").oninput();
  await node("#translate").onclick();
  assert.match(node("#status").textContent, /only translates the sample/);
  assert.equal(node("#result").value, "");
  assert.equal(node("#translate").disabled, false);
  assert.match(await read("translator/index.html"), /src="\/cove-sdk\.js"/);
  assert.doesNotMatch(await read("translator/app.js"), /Mock preview|only translates the sample|sdk-ready/);
});
