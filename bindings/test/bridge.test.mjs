import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../bridge.js", import.meta.url), "utf8");
function fixture(cove) {
  const environment = { cove, setTimeout, clearTimeout, atob, performance: { now: () => Date.now() } };
  vm.runInNewContext(source, environment, { codeGeneration: { strings: false, wasm: false } });
  const bridge = environment.CoveBridge;
  function call(method, args) {
    return new Promise(resolve => bridge.call(method, args, (json, error) => resolve({ json, error })));
  }
  return { bridge, call };
}

test("language calls wait for the host, preserve arguments and forward SDK errors", async () => {
  const gate = Promise.withResolvers();
  let count = 0;
  const { bridge, call } = fixture({
    ready: gate.promise,
    supports: method => method === "sql.query",
    sql: {
      query(sql, [value]) {
        count++;
        assert.equal(sql, "SELECT ? AS message");
        return [{ message: value }];
      },
    },
    ai: {
      generate: async () => {
        throw new Error("Permission denied");
      },
    },
    files: { open: async () => null },
  });
  const input = "\u4e16\u754c \u{1f30a} \n'\\";
  bridge.onRun(text =>
    bridge.call("sql.query", JSON.stringify(["SELECT ? AS message", [text]]), bridge.finish),
  );
  const first = bridge.run(input);
  await Promise.resolve();
  assert.equal(count, 0);
  gate.resolve();
  assert.deepEqual(JSON.parse(await first), [{ message: input }]);
  assert.equal(count, 1);
  assert.deepEqual(await call("supports", '["sql.query"]'), { json: "true", error: "" });
  assert.deepEqual(await call("ai.generate", '["Hello"]'), { json: "", error: "Permission denied" });
  assert.deepEqual(await call("files.open", "[]"), { json: "null", error: "" });
});

test("the language adapter rejects unknown methods and unregistered listeners", async () => {
  const { call } = fixture({
    ready: Promise.resolve(),
    sql: Object.create({ query: () => "inherited" }),
    ui: { onContextChange: () => "callback" },
    actions: { register: () => "callback" },
  });
  for (const method of ["constructor.call", "sql.query", "sql.missing", "ui.toString"]) {
    assert.match((await call(method, "[]")).error, /unsupported/);
  }
  for (const method of ["ui.onContextChange", "actions.register"])
    assert.match((await call(method, "[]")).error, /listener/);
  assert.match((await call("supports", "{}")).error, /array/);
  assert.ok((await call("sql.query", "{")).error);
});

test("audio and camera preserve binary values and reject malformed byte arrays", async () => {
  const { call } = fixture({
    ready: Promise.resolve(),
    supports: () => true,
    audio: {
      open: () => ({ name: "file", bytes: new Uint8Array([0, 128, 255]).buffer }),
      save: ({ bytes }) => ({
        bytes: [...new Uint8Array(bytes)],
        type: Object.prototype.toString.call(bytes),
      }),
    },
    camera: {
      capture: ({ backdrop, reference }) => [
        backdrop.constructor.name,
        ...backdrop,
        reference.pixels.constructor.name,
        ...reference.pixels,
      ],
    },
  });
  const audio = await call("audio.open", "[]");
  assert.deepEqual(JSON.parse(audio.json), { name: "file", bytes: [0, 128, 255] });
  for (const bytes of [[0, 128, 255], "AID/"]) {
    const restored = await call("audio.save", JSON.stringify([{ bytes }]));
    assert.deepEqual(JSON.parse(restored.json), { type: "[object ArrayBuffer]", bytes: [0, 128, 255] });
  }
  assert.match((await call("audio.save", '[{"bytes":[256]}]')).error, /bytes/);
  assert.deepEqual(
    JSON.parse((await call("camera.capture", '[{"backdrop":[0,127],"reference":{"pixels":[1,255]}}]')).json),
    ["Uint8ClampedArray", 0, 127, "Uint8ClampedArray", 1, 255],
  );
});

test("session results retain the id for subsequent browser calls", async () => {
  const { call } = fixture({
    ready: Promise.resolve(),
    browser: { requestSession: () => ({ id: "s", domain: "cove.test", pick() {} }), pick: id => id },
  });
  assert.deepEqual(JSON.parse((await call("browser.requestSession", '[{"purpose":"read"}]')).json), {
    id: "s",
    domain: "cove.test",
  });
  assert.equal((await call("browser.pick", '["s"]')).json, '"s"');
});

test("context changes unsubscribe and concurrent action responses use separate tokens", async () => {
  let action,
    notify,
    stops = 0;
  const { bridge, call } = fixture({
    ready: Promise.resolve(),
    actions: {
      register(name, fn) {
        assert.equal(name, "test");
        action = fn;
      },
    },
    ui: {
      onContextChange(fn) {
        notify = fn;
        fn({ width: 1 });
        return () => stops++;
      },
    },
  });
  const events = [];
  bridge.onEvent((listener, id, args) => events.push([listener, id, JSON.parse(args)]));
  await call("ui.onContextChange", "[1]");
  notify({ width: 2 });
  await call("ui.offContextChange", "[1]");
  assert.equal(stops, 1);
  assert.deepEqual(events.splice(0), [
    [1, 0, [{ width: 1 }]],
    [1, 0, [{ width: 2 }]],
  ]);
  await call("actions.register", '["test",2]');
  const a = action({ input: 1 }),
    b = action({ input: 2 }, { id: "view" });
  assert.deepEqual(events[1][2], [{ input: 2 }, { id: "view" }]);
  bridge.respond(events[1][1], '{"text":"second"}');
  bridge.respond(events[0][1], '{"text":"first"}');
  assert.equal((await a).text, "first");
  assert.equal((await b).text, "second");
});

test("action cleanup pauses across host reviews and resumes with the remaining time", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  let action;
  const image = Promise.withResolvers();
  const save = Promise.withResolvers();
  const imageStarted = Promise.withResolvers();
  const saveStarted = Promise.withResolvers();
  const { bridge, call } = fixture({
    ready: Promise.resolve(),
    actions: { register: (_, handler) => (action = handler) },
    images: {
      generate: () => {
        imageStarted.resolve();
        return image.promise;
      },
    },
    files: {
      save: () => {
        saveStarted.resolve();
        return save.promise;
      },
    },
  });
  const replies = [];
  bridge.registerAction("review", (_, complete) => replies.push(complete));
  const result = action({});
  const abandoned = action({});
  const timeout = assert.rejects(abandoned, { code: "timeout" });
  t.mock.timers.tick(10_000);
  const generating = call("images.generate", "[{}]");
  await imageStarted.promise;
  t.mock.timers.tick(599_000);
  const duringReview = action({});
  image.resolve({ ok: true });
  await generating;
  const saving = call("files.save", "[{}]");
  await saveStarted.promise;
  t.mock.timers.tick(599_000);
  save.reject(new Error("Cancelled"));
  assert.equal((await saving).error, "Cancelled");
  replies[0]('"done"');
  assert.equal(await result, "done");
  t.mock.timers.tick(170_000);
  await timeout;
  replies[2]('"also done"');
  assert.equal(await duringReview, "also done");
});

test("async calls discard old results and stale timers cannot start new work", async () => {
  const late = Promise.withResolvers(),
    started = Promise.withResolvers();
  let runId,
    executions = 0,
    delivered = 0,
    discarded = 0;
  const { bridge } = fixture({
    ready: Promise.resolve(),
    sql: {
      query() {
        executions++;
        started.resolve();
        return late.promise;
      },
    },
  });
  let request;
  const ask = id =>
    bridge.call(
      "sql.query",
      "[]",
      () => delivered++,
      () => discarded++,
      id,
    );
  bridge.onRun(async (text, complete, id) => {
    if (text === "first") {
      runId = id;
      await Promise.resolve();
      // Pass the originating token across the async boundary.
      request = ask(id);
      await started.promise;
    } else if (text === "next") await ask(runId);
    else return complete("", "", "callback_failed");
    complete("true");
  });
  await bridge.run("first");
  await bridge.run("next");
  late.resolve([]);
  await request;
  assert.deepEqual([executions, delivered, discarded], [1, 0, 2]);
  await assert.rejects(bridge.run("empty"), { code: "callback_failed" });
});

test("runs cannot overlap and errors leave the next run usable", async () => {
  const { bridge } = fixture({ ready: Promise.resolve() });
  let complete;
  bridge.onRun((_, finish) => {
    complete = finish;
  });
  const first = bridge.run("first");
  await assert.rejects(bridge.run("second"), /already in progress/);
  complete("", "Cancelled");
  await assert.rejects(first, /Cancelled/);
  const again = bridge.run("again");
  await Promise.resolve();
  complete("42", "");
  assert.equal(await again, "42");
  const { bridge: failed } = fixture({ ready: Promise.resolve() });
  failed.finish("", "Module failed to load");
  await assert.rejects(failed.ready, /failed to load/);
});

test("delayed replies and exceptions cannot settle a later run", async () => {
  const gate = Promise.withResolvers();
  const { bridge } = fixture({ ready: Promise.resolve(), sql: { query: () => gate.promise } });
  let firstDone, nextDone;
  bridge.onRun((input, finish) => {
    if (input === "first") {
      firstDone = finish;
      void bridge.call("sql.query", "[]", bridge.finish);
      throw new Error("aborted");
    }
    nextDone = finish;
  });
  await assert.rejects(bridge.run("first"), /aborted/);
  const next = bridge.run("next");
  gate.resolve("obsolete");
  await new Promise(setImmediate);
  firstDone("obsolete", "");
  nextDone("correct", "");
  assert.equal(await next, "correct");
});

test("stale replies release native callbacks without delivering results or errors", async () => {
  const late = Promise.withResolvers();
  const { bridge } = fixture({
    ready: Promise.resolve(),
    sql: {
      query: kind =>
        kind === "early"
          ? kind
          : late.promise.then(() => {
              if (kind === "error") throw new Error("late failure");
              return kind;
            }),
    },
  });
  const delivered = [],
    discarded = [],
    calls = [];
  let complete;
  bridge.onRun((input, finish) => {
    if (input === "second") {
      complete = finish;
      return;
    }
    for (const kind of ["early", "late", "error"]) {
      calls.push(
        bridge.call(
          "sql.query",
          JSON.stringify([kind]),
          json => {
            delivered.push(kind);
            finish(json, "");
          },
          () => discarded.push(kind),
        ),
      );
    }
  });
  assert.equal(await bridge.run("first"), '"early"');
  const second = bridge.run("second");
  late.resolve();
  await Promise.all(calls);
  assert.deepEqual(delivered, ["early"]);
  assert.deepEqual(discarded.sort(), ["error", "late"]);
  complete("42", "");
  assert.equal(await second, "42");
});

test("a fatal module initialization error disables an already registered handler", async () => {
  const { bridge } = fixture({ ready: Promise.resolve() });
  bridge.onRun((input, finish) => finish(input, ""));
  await bridge.ready;
  bridge.fatal("Module initialization failed");
  await assert.rejects(bridge.run("test"), {
    code: "runtime_exited",
    message: "Module initialization failed",
  });
});

test("a callback resumed after an await cannot finish a different run", async () => {
  const started = Promise.withResolvers(),
    resume = Promise.withResolvers();
  const { bridge } = fixture({ ready: Promise.resolve(), sql: { query: () => "old" } });
  let complete, callback;
  bridge.onRun(async (input, finish) => {
    if (input === "second") {
      complete = finish;
      return;
    }
    callback = bridge.call("sql.query", "[]", async json => {
      started.resolve();
      await resume.promise;
      bridge.finish(json, "");
    });
    await started.promise;
    throw new Error("first run failed");
  });
  await assert.rejects(bridge.run("first"), /first run failed/);
  const next = bridge.run("second");
  resume.resolve();
  await callback;
  complete("correct", "");
  assert.equal(await next, "correct");
});

test("a rejected handler or callback releases the run, but runtime exit requires reopening", async () => {
  const { bridge } = fixture({ ready: Promise.resolve(), sql: { query: () => [] } });
  bridge.onRun(async input => {
    if (input === "reject") throw new Error("async failure");
    if (input === "crash") return bridge.fatal("Go exited");
    bridge.call(
      "sql.query",
      "[]",
      input === "throw"
        ? () => {
            throw new Error("bad callback");
          }
        : bridge.finish,
    );
  });
  await assert.rejects(bridge.run("reject"), /async failure/);
  await assert.rejects(bridge.run("throw"), /bad callback/);
  assert.equal(await bridge.run("success"), "[]");
  await assert.rejects(bridge.run("crash"), { code: "runtime_exited" });
  await assert.rejects(bridge.run("again"), /Go exited/);
});

test("host codes survive JSON callbacks and supports includes only callable methods", async () => {
  const { bridge, call } = fixture({
    ready: Promise.resolve(),
    supports: () => true,
    ui: { onContextChange() {} },
    browser: { tabs: { list: () => [1] } },
    ai: {
      generate() {
        throw Object.assign(new Error("No"), { code: "permission_denied" });
      },
    },
  });
  assert.equal((await call("supports", '["ui.onContextChange"]')).json, "true");
  assert.equal((await call("supports", '["browser.tabs.list"]')).json, "true");
  assert.equal((await call("browser.tabs.list", "[]")).json, "[1]");
  bridge.onRun(() => bridge.call("ai.generate", "[]", bridge.finish));
  await assert.rejects(bridge.run("test"), { code: "permission_denied", message: "No" });
});

test("action and context calls never borrow the run that happens to be pending", async () => {
  const late = Promise.withResolvers();
  const values = [];
  let action, notify, finish, request;
  const { bridge } = fixture({
    ready: Promise.resolve(),
    sql: { dataVersion: () => late.promise },
    actions: { register: (_, handler) => (action = handler) },
    ui: {
      onContextChange(handler) {
        notify = handler;
        handler({ width: 1 });
        return () => {};
      },
    },
  });
  const replies = [];
  bridge.registerAction("echo", async (_, complete) => {
    await Promise.resolve();
    request = bridge.call("sql.dataVersion", "[]", json => {
      values.push("action");
      complete(json);
    });
  });
  bridge.onRun((_, done) => {
    finish = done;
    // The initial notification is synchronous and re-enters the run.
    bridge.onContextChange(() => {
      replies.push(bridge.call("sql.dataVersion", "[]", () => values.push("context")));
    });
  });
  const run = bridge.run("test");
  await new Promise(setImmediate);
  const reply = action({});
  notify({ width: 2 });
  await new Promise(setImmediate);
  finish("true");
  assert.equal(await run, "true");
  late.resolve("ok");
  await Promise.all([...replies, request]);
  try {
    assert.deepEqual(values.sort(), ["action", "context", "context"]);
    assert.equal(await reply, "ok");
  } finally {
    // Also clear the action timer if a missing callback fails the assertion.
    bridge.fatal("Test complete");
    await reply.catch(() => {});
  }
});

test("WebAssembly listener changes and acknowledgements finish in the same turn", async () => {
  const effects = [];
  const { bridge } = fixture({
    ready: Promise.resolve(),
    sdkVersion: "test",
    actions: { register: name => effects.push(name) },
    ui: {
      onContextChange(notify) {
        notify({ width: 1 });
        return () => effects.push("stop");
      },
    },
  });
  bridge.onEvent(id => effects.push(id));
  const calls = [];
  bridge.onRun((text, finish, id) => {
    // This earlier metadata call ends the run on its first reply.
    calls.push(bridge.call("sdkVersion", "[]", finish, undefined, id));
    const change = (method, args) =>
      calls.push(
        bridge.call(
          method,
          args,
          (json, error) => effects.push(error || JSON.parse(json)),
          () => effects.push("discarded"),
          id,
        ),
      );
    if (text === "add") {
      change("ui.onContextChange", "[8]");
      change("actions.register", '["echo",9]');
    } else change("ui.offContextChange", "[8]");
  });
  for (const text of ["add", "remove"]) {
    assert.equal(await bridge.run(text), '"test"');
    await Promise.all(calls.splice(0));
  }
  assert.deepEqual(effects, [8, 8, "echo", null, "stop", null]);
});

test("a stale run cannot register an action, add a listener or remove a live one", async () => {
  const effects = [];
  const { bridge } = fixture({
    ready: Promise.resolve(),
    actions: { register: name => effects.push(name) },
    ui: {
      onContextChange() {
        effects.push("subscribe");
        return () => effects.push("stop");
      },
    },
  });
  let staleId;
  bridge.onEvent(() => {});
  bridge.onRun((_, done, id) => {
    staleId = id;
    done("true");
  });
  await bridge.run("old");
  const call = (method, args, id) =>
    bridge.call(
      method,
      args,
      () => effects.push("ok"),
      () => effects.push("cancelled"),
      id,
    );
  await call("ui.onContextChange", "[8]", 0);
  await call("actions.register", '["echo",9]', staleId);
  await call("ui.onContextChange", "[10]", staleId);
  await call("ui.offContextChange", "[8]", staleId);
  await call("ui.offContextChange", "[8]", 0);
  assert.deepEqual(effects, ["subscribe", "ok", "cancelled", "cancelled", "cancelled", "stop", "ok"]);
});

test("after an await, use the run completion callback or an explicit run ID", { timeout: 2000 }, async () => {
  const { bridge } = fixture({ ready: Promise.resolve(), sql: { dataVersion: () => "live" } });
  bridge.onRun(async (input, complete, id) => {
    await Promise.resolve();
    if (input === "token") return bridge.call("sql.dataVersion", "[]", bridge.finish, undefined, id);
    if (input === "complete") return bridge.call("sql.dataVersion", "[]", complete);
    await bridge.call("sql.dataVersion", "[]", bridge.finish);
  });
  // An ambiguous finish must reject the awaiting caller without leaving it busy.
  await assert.rejects(bridge.run("unowned"), { code: "callback_failed" });
  assert.equal(await bridge.run("complete"), '"live"');
  assert.equal(await bridge.run("token"), '"live"');
});
