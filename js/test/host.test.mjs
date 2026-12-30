import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { createMockCove } from "@tokenfunplus/cove-sdk/mock";

const source = await readFile(new URL("../dist/host/cove-sdk.js", import.meta.url), "utf8");
function host({ phone = false } = {}) {
  const messages = [];
  const events = {};
  const timers = new Set();
  const parent = {
    postMessage(data) {
      messages.push(structuredClone(data));
    },
  };
  class MessagePort {
    postMessage(data) {
      parent.postMessage(data);
    }
  }
  const window = phone ? { covePhonePort: new MessagePort() } : {};
  const document = { documentElement: { dataset: {}, style: { setProperty() {} } } };
  let tick;
  vm.runInNewContext(source.replaceAll("__COVE_HOST_VERSION__", "test-host"), {
    window,
    parent,
    document,
    MessagePort,
    TextEncoder,
    ArrayBuffer,
    crypto: { randomUUID },
    addEventListener(name, listener) {
      events[name] = listener;
    },
    setInterval(callback) {
      tick = callback;
      return 1;
    },
    clearInterval() {
      tick = undefined;
    },
    setTimeout(expire, ms) {
      const timer = { expire, ms };
      timers.add(timer);
      return timer;
    },
    clearTimeout(timer) {
      timers.delete(timer);
    },
  });
  const send = (data, source = parent) =>
    (phone ? window.covePhonePort.onmessage : events.message)({
      source,
      data: { namespace: "cove-spike", ...data },
    });
  const { documentId } = messages[0];
  return { sdk: window.cove, documentId, timers, messages, events, send, retry: () => tick?.() };
}

function methods(api, prefix = "") {
  return Object.entries(api)
    .flatMap(([group, entries]) =>
      entries && typeof entries === "object" && group !== "mock"
        ? methods(entries, prefix + group + ".")
        : prefix && typeof entries === "function"
          ? [prefix + group]
          : [],
    )
    .sort();
}

test("host script is self-contained, versioned for Cove and exposes the full mock surface", () => {
  const { sdk } = host();
  assert.equal(sdk.version, "test-host");
  assert.equal(source.match(/sdkVersion: "([^"]+)"/)?.[1], "1.26.0-dev");
  assert.equal(sdk.sdkVersion, "1.26.0-dev");
  assert.equal(methods(sdk).length, 72);
  assert.deepEqual(methods(sdk), methods(createMockCove()));
  assert.ok(Object.isFrozen(sdk) && Object.isFrozen(sdk.sql));
});

test("startup requires theme and context, ignores unrelated frames and stale document data", async () => {
  const h = host();
  let ready = false;
  h.sdk.ready.then(() => {
    ready = true;
  });
  await h.send({ type: "theme", value: "light" });
  await h.send({ type: "host-context", value: { width: 900 } }, {});
  await h.send({ type: "host-context", value: { suggestedText: { text: "stale" } } });
  await h.send({ type: "host-context", documentId: "old", value: { width: 500 } });
  assert.equal(ready, false);
  assert.equal(h.sdk.ui.getContext().width, 0);
  await h.send({ type: "host-context", documentId: h.documentId, value: { width: 320 } });
  await h.sdk.ready;
  assert.equal(h.sdk.ui.getContext().width, 320);
  const silent = host();
  for (let i = 0; i < 42; i++) silent.retry();
  await assert.rejects(silent.sdk.ready, /Reopen/);
  assert.equal(silent.messages.length, 40);
});

test("SQL request envelopes, parallel responses, error codes and timeouts preserve a single write", async () => {
  const h = host();
  const a = h.sdk.sql.query("SELECT ?", [1]);
  const b = h.sdk.sql.execute("INSERT INTO t VALUES (?)", [2]);
  const [first, second] = h.messages.slice(-2);
  assert.deepEqual(first.params, { statement: { sql: "SELECT ?", params: [1] } });
  assert.equal(second.documentId, undefined);
  await h.send({ type: "response", id: second.id, error: "Denied", code: "blocked" });
  await assert.rejects(b, { message: "Denied", code: "blocked" });
  const rows = [{ id: 1 }];
  await h.send({ type: "response", id: first.id, value: { rows } });
  assert.equal(await a, rows);
  assert.equal(h.timers.size, 0);
  const write = h.sdk.sql.execute("DELETE FROM t");
  const [timer] = h.timers;
  assert.equal(timer.ms, 10000);
  timer.expire();
  await assert.rejects(write, { message: /interrupted/, code: "timeout" });
  h.retry();
  assert.equal(h.messages.filter(m => m.params?.statement?.sql === "DELETE FROM t").length, 1);
});

test("failed sends release pending slots, and closing a page rejects every outstanding review", async () => {
  const h = host();
  await assert.rejects(h.sdk.ui.confirm({ title: "test", uncloneable() {} }), /clone/i);
  assert.equal(h.timers.size, 0);
  const pending = Array.from({ length: 32 }, () => h.sdk.files.open());
  await assert.rejects(h.sdk.files.open(), /Too many/);
  h.events.pagehide({ persisted: false });
  await Promise.all(pending.map(p => assert.rejects(p, { message: /cancelled/, code: "cancelled" })));
  assert.equal(h.timers.size, 0);
});

test("cache restoration cancels desktop reviews and preserves unbound storage and cancellation replies", async () => {
  const h = host();
  await h.send({
    type: "host-context",
    documentId: h.documentId,
    value: { surface: "panel", methods: ["browser.tabs.commit"] },
  });
  const generate = h.sdk.ai.generate("test");
  const draft = h.sdk.chat.addToDraft("review");
  const commit = h.sdk.browser.tabs.commit({ approval: "approval" });
  const cancel = h.sdk.ai.cancel();
  const query = h.sdk.sql.query("SELECT 1");
  const [modelRequest, draftRequest, , cancelRequest, queryRequest] = h.messages.slice(-5);
  assert.equal(modelRequest.documentId, undefined);
  assert.equal(draftRequest.documentId, undefined);
  h.events.pagehide({ persisted: true });
  h.events.pageshow({ persisted: true });
  assert.notEqual(h.messages.at(-1).documentId, h.documentId);
  await h.send({ type: "response", id: modelRequest.id, value: "old result" });
  await h.send({ type: "response", id: draftRequest.id, value: { ok: true } });
  await assert.rejects(generate, { code: "cancelled" });
  await assert.rejects(draft, { code: "cancelled" });
  await assert.rejects(commit, { code: "tab_commit_unknown" });
  assert.equal(h.timers.size, 2);
  await h.send({ type: "response", id: cancelRequest.id, value: true });
  await h.send({ type: "response", id: queryRequest.id, value: { rows: [1] } });
  assert.equal(await cancel, true);
  assert.deepEqual(await query, [1]);
  assert.equal(h.timers.size, 0);
});

test("a cached phone document retains AI and draft requests on its private port", async () => {
  const h = host({ phone: true });
  const generate = h.sdk.ai.generate("test");
  const draft = h.sdk.chat.addToDraft("review");
  const [modelRequest, draftRequest] = h.messages.slice(-2);
  h.events.pagehide({ persisted: true });
  h.events.pageshow({ persisted: true });
  assert.equal(h.messages.at(-1).documentId, h.documentId);
  await h.send({ type: "response", id: modelRequest.id, value: "answer" });
  await h.send({ type: "response", id: draftRequest.id, value: { ok: true } });
  assert.equal(await generate, "answer");
  assert.equal((await draft).ok, true);
  assert.equal(h.timers.size, 0);
});

test("a host listener that fails during initial delivery is removed only if newly added", async () => {
  const h = host();
  const error = new Error("Not ready");
  let fail = true;
  let calls = 0;
  const listener = () => {
    calls++;
    if (fail) throw error;
  };
  assert.throws(() => h.sdk.ui.onContextChange(listener), error);
  await h.send({ type: "host-context", value: { width: 1 } });
  assert.equal(calls, 1);
  fail = false;
  const stop = h.sdk.ui.onContextChange(listener);
  fail = true;
  assert.throws(() => h.sdk.ui.onContextChange(listener), error);
  fail = false;
  await h.send({ type: "host-context", value: { width: 2 } });
  assert.equal(calls, 4);
  stop();
  await h.send({ type: "host-context", value: { width: 3 } });
  assert.equal(calls, 4);
});

test("desktop OCR discards provided images and phone requests retain their port across cache restoration", async () => {
  for (const phone of [false, true]) {
    const h = host({ phone });
    await h.send({ type: "host-context", value: { methods: ["images.extractText", "local.table"] } });
    const pending = h.sdk.images.extractText({ image: "test" });
    const request = h.messages.at(-1);
    assert.deepEqual(request.params, phone ? { image: "test" } : {});
    assert.equal(request.documentId, h.documentId);
    if (phone) {
      await assert.rejects(h.sdk.local.table(), /Mac/);
      h.events.pagehide({ persisted: true });
      h.events.pageshow({ persisted: true });
    }
    await h.send({ type: "response", id: request.id, documentId: "stale", value: 1 });
    await h.send({ type: "response", id: request.id, documentId: h.documentId, value: null });
    assert.equal(await pending, null);
  }
});

test("phone acknowledgements match desktop objects and keep host errors intact", async () => {
  const h = host({ phone: true });
  await h.send({
    type: "host-context",
    value: { phone: true, connected: true, methods: ["ui.toast", "speech.stop"] },
  });
  for (const [call, method, key] of [
    [() => h.sdk.ui.toast("Saved"), "ui.toast", "ok"],
    [() => h.sdk.speech.stop(), "speech.stop", "stopped"],
  ]) {
    for (const value of [true, false, { [key]: true, extra: 1 }]) {
      const pending = call();
      const request = h.messages.at(-1);
      assert.equal(request.method, method);
      await h.send({ type: "response", id: request.id, value });
      const result = await pending;
      if (typeof value === "boolean") assert.deepEqual({ ...result }, { [key]: value });
      else assert.equal(result, value);
    }
    const pending = call();
    await h.send({ type: "response", id: h.messages.at(-1).id, error: "Denied", code: "blocked" });
    await assert.rejects(pending, { message: "Denied", code: "blocked" });
  }
  assert.equal(h.timers.size, 0);
});

test("disconnected phone requests are rejected before sending and never replayed", async () => {
  const h = host({ phone: true });
  await h.send({ type: "host-context", value: { phone: true, connected: false, methods: ["sql.execute"] } });
  await assert.rejects(h.sdk.sql.execute("DELETE FROM notes"), /Connection interrupted/);
  await h.send({ type: "host-context", value: { connected: true } });
  assert.equal(h.messages.filter(m => m.type === "request").length, 0);
  const pending = h.sdk.sql.execute("DELETE FROM notes");
  const request = h.messages.at(-1);
  assert.equal(request.method, "sql.execute");
  await h.send({ type: "response", id: request.id, value: { changes: 1 } });
  assert.equal((await pending).changes, 1);
});

test("host errors expose only fixed categories and action results use their invocation ID", async () => {
  const h = host();
  h.events.error({ message: "private" });
  h.events.unhandledrejection({ reason: "private" });
  assert.deepEqual(
    h.messages.slice(-2).map(m => m.kind),
    ["script_error", "promise_rejection"],
  );
  assert(!JSON.stringify(h.messages).includes("private"));
  h.sdk.actions.register("show", async input => ({ text: input.message }));
  await h.send({ type: "invoke", id: "turn", name: "show", input: { message: "hello" } });
  assert.deepEqual(h.messages.at(-1), {
    namespace: "cove-spike",
    type: "action-result",
    id: "turn",
    value: { text: "hello" },
  });
});

test("a phone camera requires a document-bound grant and a matching reply", async () => {
  const h = host({ phone: true });
  const value = { phone: true, connected: true, camera: true, methods: ["camera.capture"] };
  await h.send({ type: "host-context", value });
  assert.equal(h.sdk.supports("camera.capture"), false);
  await h.send({ type: "host-context", documentId: h.documentId, value });
  await h.send({ type: "host-context", value: { cameraLooks: true } });
  await assert.rejects(h.sdk.camera.capture({ count: 3 }), /one photo/);
  await h.send({ type: "host-context", documentId: h.documentId, value: { cameraLooks: true } });
  const options = { count: 3, look: { zoom: 2 }, highResolution: true, timerSeconds: 3 };
  const capture = h.sdk.camera.capture(options);
  const request = h.messages.at(-1);
  assert.equal(request.documentId, h.documentId);
  assert.deepEqual(request.params, options);
  assert.equal([...h.timers][0].ms, 120000);
  const reply = { type: "response", id: request.id, value: null };
  await h.send(reply);
  await h.send({ ...reply, documentId: "old" });
  assert.equal(h.timers.size, 1);
  await h.send({ ...reply, documentId: h.documentId });
  assert.equal(await capture, null);
  assert.equal(h.timers.size, 0);
});

test("phone storage has a separate timeout and never resumes an interrupted upload", async () => {
  const h = host({ phone: true });
  const update = value => h.send({ type: "host-context", documentId: h.documentId, value });
  await update({
    phone: true,
    connected: true,
    phoneCanEdit: true,
    methods: ["media.put", "media.remove", "media.export"],
  });
  assert.equal(h.sdk.supports("media.remove"), false);
  const upload = h.sdk.media.put({ dataUrl: "data:image/png;base64," + "A".repeat(224 * 1024 + 4) });
  const head = h.messages.at(-1);
  assert.equal(head.params.media.chunk.length, 224 * 1024);
  assert.equal(head.params.media.final, false);
  assert.equal([...h.timers][0].ms, 50000);
  await update({ connected: false });
  await update({ connected: true });
  await h.send({ type: "response", id: head.id, value: { id: "partial" } });
  await assert.rejects(upload, /interrupted/);
  assert.equal(h.messages.at(-1), head);
  await update({ phoneCanEdit: false });
  await assert.rejects(h.sdk.media.put({ dataUrl: "data:image/png;base64,AAAA" }), /compatible/);
  const download = h.sdk.media.export({ name: "one.png", dataUrl: "data:image/png;base64,AAAA" });
  assert.equal([...h.timers][0].ms, 120000);
  await h.send({
    type: "response",
    id: h.messages.at(-1).id,
    documentId: h.documentId,
    value: { downloaded: false },
  });
  assert.equal((await download).downloaded, false);
});

test("host action dispatch selects only explicitly registered functions", async () => {
  const h = host();
  let calls = 0;
  const handler = async () => ({ text: String(++calls) });
  h.sdk.actions.register("notes.read", handler);
  assert.throws(() => h.sdk.actions.register("bad", {}), /once with a function/);
  assert.throws(() => h.sdk.actions.register("notes.read", handler), /once with a function/);

  for (const name of ["missing", "constructor", "toString", "__proto__", ["notes.read"]]) {
    await h.send({ type: "invoke", id: "unknown", name, input: {} });
    const reply = h.messages.at(-1);
    assert.equal(reply.type, "action-result");
    assert.equal(reply.id, "unknown");
    assert.match(reply.error, /not registered/);
  }
  const request = { type: "invoke", id: "valid", name: "notes.read", input: {} };
  await h.send(request, {});
  assert.equal(calls, 0);
  await h.send(request);
  assert.equal(calls, 1);
  assert.deepEqual(h.messages.at(-1).value, { text: "1" });
});
