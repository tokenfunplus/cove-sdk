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

async function loadExample(name, window = {}) {
  if (!window.cove) assert.doesNotMatch(await read(name + "/index.html"), /cove-sdk\.js/);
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
  vm.runInNewContext(await read(name + "/app.js"), { document, Event, window });
  await new Promise(resolve => setImmediate(resolve));
  return document.querySelector;
}

test("standalone demo summarizes a sample and uses the reviewed edit when adding to the draft", async () => {
  const node = await loadExample("demo");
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
  const node = await loadExample("translator-demo");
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

test("translator keeps the reviewed result and status across host resize events", async () => {
  const { createMockCove } = await import("../dist/mock.js");
  let prompt;
  const cove = createMockCove({
    handlers: {
      "ai.generateLocal": text => {
        prompt = text;
        return "Bonjour";
      },
    },
  });
  const node = await loadExample("translator", { cove });
  node("#language").value = "French";
  node("#sample").onclick();
  await node("#translate").onclick();
  cove.mock.setContext({ width: 320 });
  assert.match(prompt, /entire translation in French/);
  assert.equal(node("#result").value, "Bonjour");
  assert.match(node("#status").textContent, /Review the translation/);
  node("#language").value = "Chinese";
  node("#language").onchange();
  assert.equal(node("#result").value, "");
  assert.match(node("#status").textContent, /Choose a language/);
  await node("#translate").onclick();
  assert.match(prompt, /entire translation in Simplified Chinese/);
});

const sampleBlock = { title: "Design review", date: "2030-05-20", time: "15:30", minutes: "45" };

test("Timebox advertises a panel and accepts the complete Calendar task contract", async () => {
  const manifest = JSON.parse(await read("timebox/manifest.json"));
  assert.equal(manifest.views.panel, "index.html");
  assert.ok(manifest.views.suggestFor.includes("Plan a focus session"));
  assert.deepEqual(manifest.capabilities, []);
  const { name, inputSchema } = manifest.actions[0];
  assert.equal(name, "schedule.prepare");
  assert.equal(inputSchema.type, "object");
  assert.deepEqual(inputSchema.required.toSorted(), Object.keys(sampleBlock).sort());
  for (const [key, limit] of Object.entries({ title: 96, date: 10, time: 5, minutes: 3 })) {
    const field = inputSchema.properties[key];
    assert.equal(field.type, "string");
    assert.equal(field.maxLength, limit);
    assert.equal(field.minLength, ["date", "time"].includes(key) ? limit : 1);
  }
  assert.match(await read("timebox/index.html"), /src="\/cove-sdk\.js"/);
  assert.doesNotMatch(await read("timebox/app.js"), /mock\.invoke|sdk-ready|2030-05-20/);
});

test("Timebox mock runs the registered action and can discard a proposal", async () => {
  const node = await loadExample("timebox-demo");
  assert.equal(node("#sample").hidden, false);
  await node("#sample").onclick();
  assert.equal(node("#title").value, sampleBlock.title);
  assert.equal(node("#save").disabled, false);
  node("#discard").onclick();
  assert.equal(node("#title").value, "");
  assert.equal(node("#save").disabled, true);
});

test("Timebox saves only user-confirmed edits, preserves unsaved work and reopens the same copy", async t => {
  const { createMockCove } = await import("../dist/mock.js");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  let migrated = false;
  const open = async () => {
    const cove = createMockCove({
      context: { surface: "panel" },
      handlers: {
        "sql.migrate": steps => {
          if (!migrated) for (const { sql } of steps.flat()) db.exec(sql);
          migrated = true;
        },
        "sql.query": sql => db.prepare(sql).all(),
        "sql.execute": (sql, params) => db.prepare(sql).run(...params),
      },
    });
    return {
      node: await loadExample("timebox", { cove }),
      prepare: input => cove.mock.invoke("schedule.prepare", input),
    };
  };
  const { node, prepare } = await open();
  const rows = () => db.prepare("SELECT * FROM block").all();
  assert.equal(node("#title").value, "");
  for (const invalid of [
    { title: " " },
    { title: "x".repeat(97) },
    { date: "2030-02-30" },
    { time: "24:00" },
    { minutes: 45 },
    { minutes: "721" },
  ]) {
    await assert.rejects(prepare({ ...sampleBlock, ...invalid }), /title|date|time|duration/);
  }
  assert.equal(node("#title").value, "");
  assert.match((await prepare(sampleBlock)).text, /proposed block for review/);
  assert.equal(rows().length, 0);
  const edited = "Morgan's review";
  node("#title").value = edited;
  node("#editor").oninput();
  await assert.rejects(prepare(sampleBlock), /Save or discard/);
  assert.equal(node("#title").value, edited);
  await node("#save").onclick();
  assert.equal(rows().length, 1);
  const reopened = await open();
  assert.equal(reopened.node("#title").value, edited);
  await reopened.prepare({ ...sampleBlock, minutes: "720" });
  reopened.node("#discard").onclick();
  assert.equal(reopened.node("#title").value, edited);
  assert.equal(rows()[0].minutes, "45");
  await reopened.prepare({ ...sampleBlock, minutes: "30" });
  await reopened.node("#save").onclick();
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].minutes, "30");
});
