import { strict as assert } from "node:assert";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { createDraftSession } from "./electron/drafts.mjs";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { setImmediate as tick } from "node:timers/promises";

async function host(t, pause) {
  const calls = [];
  const { promise, resolve } = Promise.withResolvers();
  const server = createServer((req, res) => {
    req.resume();
    const route = req.url.split("/").at(-1);
    calls.push(route);
    if (route === pause) {
      resolve(res);
      return;
    }
    if (route === "connection" || route === "confirm") {
      res.writeHead(204).end();
    } else {
      const body =
        route === "pair"
          ? { token: "a".repeat(43), confirm: true }
          : { models: [{ id: "local", name: "Local" }] };
      res
        .writeHead(route === "pair" ? 201 : 200, { "Content-Type": "application/json" })
        .end(JSON.stringify(body));
    }
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { calls, code: "cove1." + server.address().port + "." + "b".repeat(43), paused: promise };
}

for (const stage of ["pair", "generate"]) {
  test("Electron defers quit and revokes while awaiting " + stage, { timeout: 5000 }, async t => {
    const { calls, code, paused } = await host(t, stage);
    const app = new EventEmitter();
    const quit = once(app, "quit");
    let deferred = false;
    app.quit = () => app.emit("quit");
    app.exit = () => assert.fail("Forced quit");
    const write = createDraftSession(app);
    const result = write(code, "example");
    const response = await paused;
    app.emit("before-quit", {
      preventDefault: () => {
        deferred = true;
      },
    });
    assert.ok(deferred);
    if (stage === "pair") {
      response
        .writeHead(201, { "Content-Type": "application/json" })
        .end(JSON.stringify({ token: "a".repeat(43), confirm: true }));
    }
    await quit;
    assert.ok((await result).error);
    assert.deepEqual(
      calls,
      stage === "pair" ? ["pair", "connection"] : ["pair", "confirm", "models", "generate", "connection"],
    );
  });
}

const { JSDOM } = createRequire(new URL("../../js/package.json", import.meta.url))("jsdom");
const readUI = file => readFileSync(new URL("./ui/" + file, import.meta.url), "utf8");

function draftWindow(t, { invoke, generate }) {
  const { window } = new JSDOM(readUI("index.html"), { runScripts: "outside-only" });
  t.after(() => window.close());
  let closeFailed;
  if (invoke) {
    window.__TAURI__ = {
      core: { invoke, Channel: class {} },
      event: {
        async listen(name, listener) {
          assert.equal(name, "close-failed");
          closeFailed = payload => listener({ payload });
        },
      },
    };
  } else window.desktop = { generate };
  window.eval(readUI("main.js"));
  const get = id => window.document.getElementById(id);
  const input = (id, value) => {
    get(id).value = value;
    get(id).dispatchEvent(new window.Event("input", { bubbles: true }));
  };
  const click = async id => {
    assert.ok(!get(id).disabled && !get(id).hidden, id + " should be available");
    get(id).click();
    await tick();
  };
  return { get, input, click, closeFailed };
}

test("Tauri streams the selected model and restores the previous draft on stop or failure", async t => {
  const models = [
    { id: "1", name: "One" },
    { id: "2", name: "Two" },
  ];
  const pending = Promise.withResolvers();
  const requests = [];
  const { get, input, click } = draftWindow(t, {
    async invoke(method, args) {
      if (method === "connect" || method === "refresh_models") return { models };
      if (method === "cancel") return pending.reject({ code: "cancelled", connected: true });
      if (method === "generate") {
        requests.push(args);
        args.onUpdate.onmessage("partial");
        if (requests.length === 1) return { text: "previous" };
        if (requests.length === 2) return pending.promise;
        throw { code: "disconnected", connected: false, message: "Pair again." };
      }
      throw Error("Unexpected call");
    },
  });
  input("code", "test");
  await click("connect");
  assert.equal(get("code").value, "");
  input("model", "2");
  await click("refresh");
  input("prompt", "example");
  await click("generate");
  assert.equal(requests[0].modelId, "2");
  assert.equal(get("output").textContent, "previous");
  await click("generate");
  assert.equal(get("output").textContent, "partial");
  requests[0].onUpdate.onmessage("late");
  assert.equal(get("output").textContent, "partial");
  requests[1].onUpdate.onmessage("revision");
  assert.equal(get("output").textContent, "revision");
  await click("cancel");
  requests[1].onUpdate.onmessage("late");
  assert.equal(get("output").textContent, "previous");
  assert.match(get("status").textContent, /stopped/);
  input("prompt", "x".repeat(12001));
  assert.ok(get("generate").disabled);
  assert.equal(get("output").textContent, "previous");
  input("prompt", "example");
  await click("generate");
  assert.equal(get("output").textContent, "previous");
  assert.equal(get("status").textContent, "Pair again.");
  assert.ok(!get("pairing").hidden && get("generate").disabled);
});

test("Tauri keeps disconnection retryable without offering another generation", async t => {
  let attempts = 0;
  const { get, input, click } = draftWindow(t, {
    async invoke(method) {
      if (method === "connect") return { models: [{ id: "x", name: "Text" }] };
      assert.equal(method, "disconnect");
      if (++attempts === 1)
        throw {
          code: "revocationUnconfirmed",
          message: "Revoke manually.",
          connected: false,
          retryDisconnect: true,
        };
    },
  });
  input("code", "test");
  input("prompt", "Write");
  await click("connect");
  await click("disconnect");
  assert.ok(get("generate").disabled && get("connect").disabled && get("refresh").disabled);
  assert.match(get("disconnect").textContent, /Retry/);
  await click("disconnect");
  assert.equal(attempts, 2);
  assert.ok(!get("pairing").hidden);
});

test("Electron validates before pairing and keeps the code and previous draft on failure", async t => {
  let calls = 0;
  const { get, input, click } = draftWindow(t, {
    async generate() {
      return ++calls === 1 ? { text: "final" } : { error: "Check the code." };
    },
  });
  input("code", "first");
  input("prompt", "\u{1f604}".repeat(12000));
  await click("generate");
  input("code", "next");
  for (const value of ["\0x", "x".repeat(12001)]) {
    input("prompt", value);
    assert.ok(get("generate").disabled);
    assert.equal(get("code").value, "next");
  }
  input("prompt", "retry");
  await click("generate");
  assert.equal(calls, 2);
  assert.equal(get("output").textContent, "final");
  assert.equal(get("code").value, "next");
  assert.equal(get("status").textContent, "Check the code.");
});

test("Tauri clears only a redeemed pairing code", async t => {
  let consumed = false;
  const { get, input, click } = draftWindow(t, {
    async invoke() {
      throw {
        code: consumed ? "modelUnavailable" : "unavailable",
        connected: false,
        codeConsumed: consumed,
        message: consumed ? "Install a model." : "Start Cove.",
      };
    },
  });
  input("code", "example");
  await click("connect");
  assert.equal(get("code").value, "example");
  consumed = true;
  await click("connect");
  assert.equal(get("code").value, "");
  assert.ok(get("connect").disabled);
  assert.equal(get("status").textContent, "Install a model.");
});

test("Tauri ties Stop to the original ID and ignores replies after Stop", async t => {
  const generations = [];
  const cancelled = [];
  const stop = Promise.withResolvers();
  const { get, input, click } = draftWindow(t, {
    async invoke(method, args) {
      if (method === "connect" || method === "refresh_models") return { models: [{ id: "1", name: "A" }] };
      if (method === "cancel") {
        cancelled.push(args.operationId);
        return stop.promise;
      }
      const result = Promise.withResolvers();
      generations.push({ ...args, ...result });
      return result.promise;
    },
  });
  input("code", "example");
  input("prompt", "example");
  await click("connect");
  await click("refresh");
  await click("generate");
  await click("cancel");
  assert.deepEqual(cancelled, [generations[0].operationId]);
  assert.deepEqual(cancelled, [3]);
  generations[0].resolve({ text: "late" });
  await tick();
  assert.equal(get("output").textContent, "");
  await click("generate");
  assert.ok(generations[1].operationId > cancelled[0]);
  generations[1].onUpdate.onmessage("fresh");
  stop.reject(new Error("old cancel"));
  await tick();
  assert.equal(get("output").textContent, "fresh");
  assert.match(get("status").textContent, /Writing/);
  generations[1].resolve({ text: "complete" });
  await tick();
  assert.equal(get("output").textContent, "complete");
});

test("Tauri rolls back a completed connection when Cancel wins in the webview", async t => {
  const pair = Promise.withResolvers();
  const methods = [];
  const { get, input, click } = draftWindow(t, {
    async invoke(method, args) {
      methods.push([method, args?.operationId]);
      if (method === "connect") return pair.promise;
    },
  });
  input("code", "example");
  await click("connect");
  await click("cancel");
  pair.resolve({ models: [{ id: "x", name: "Text" }] });
  await tick();
  assert.deepEqual(methods, [
    ["connect", 1],
    ["cancel", 1],
    ["disconnect", undefined],
  ]);
  assert.equal(get("code").value, "");
  assert.ok(!get("pairing").hidden && get("generate").disabled);
});

test("A failed close blocks work, survives delayed IPC, and supports retry and explicit quit", async t => {
  const pending = Promise.withResolvers();
  const methods = [];
  let updates;
  const { get, input, click, closeFailed } = draftWindow(t, {
    async invoke(method, args) {
      methods.push(method);
      if (method === "connect") return { models: [{ id: "m", name: "Text" }] };
      if (method === "generate") {
        updates = args.onUpdate;
        return pending.promise;
      }
      if (method === "disconnect") throw { retryDisconnect: true, connected: false };
    },
  });
  input("code", "example");
  input("prompt", "example");
  await click("connect");
  await click("generate");
  updates.onmessage("partial");
  closeFailed({ retryDisconnect: true });
  pending.resolve({ text: "late" });
  updates.onmessage("late");
  await tick();
  assert.equal(get("output").textContent, "");
  const alert = get("closeFailure");
  const document = alert.ownerDocument;
  assert.ok(!alert.hidden && get("prompt").form.hidden && get("output").closest("section").hidden);
  assert.equal(document.activeElement, get("retryQuit"));
  for (const id of ["forceQuit", "retryQuit"]) {
    document.activeElement.dispatchEvent(
      new document.defaultView.KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
    );
    assert.equal(document.activeElement, get(id));
  }
  assert.ok(get("generate").disabled && get("connect").disabled && get("disconnect").disabled);
  await click("retryQuit");
  assert.ok(!get("retryQuit").disabled && !get("forceQuit").disabled);
  await click("forceQuit");
  assert.deepEqual(methods, ["connect", "generate", "disconnect", "force_quit"]);
});

test("Tauri never offers to retry a lost grant without credentials", async t => {
  const { get, closeFailed } = draftWindow(t, { invoke: async () => assert.fail("No call expected") });
  closeFailed({ retryDisconnect: false });
  assert.ok(!get("closeFailure").hidden && get("retryQuit").hidden);
  assert.equal(get("closeTitle").ownerDocument.activeElement, get("closeTitle"));
  assert.match(get("closeMessage").textContent, /Desktop apps/);
});

test("Electron model inventory failure consumes a redeemed code", async t => {
  const service = await host(t, "models");
  const { draft } = await import("./dist/client.mjs");
  const result = Promise.withResolvers();
  const { get, input, click } = draftWindow(t, {
    async generate(...args) {
      const reply = await draft(...args);
      result.resolve(reply);
      return reply;
    },
  });
  input("code", service.code);
  input("prompt", "example");
  await click("generate");
  (await service.paused).writeHead(200, { "content-type": "application/json" }).end('{"models":[]}');
  assert.equal((await result.promise).codeConsumed, true);
  await tick();
  assert.equal(get("code").value, "");
  assert.deepEqual(service.calls, ["pair", "confirm", "models", "connection"]);
});
