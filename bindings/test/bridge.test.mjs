import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../bridge.js", import.meta.url), "utf8");
function fixture(cove) {
  const environment = { cove };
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

test("the language adapter only invokes JSON-compatible public SDK methods", async () => {
  const { call } = fixture({
    ready: Promise.resolve(),
    sql: Object.create({ query: () => "inherited" }),
    ui: { onContextChange: () => "callback" },
    actions: { register: () => "callback" },
  });
  for (const method of [
    "constructor.call",
    "sql.query",
    "ui.onContextChange",
    "actions.register",
    "sql.missing",
    "ui.toString",
  ]) {
    assert.match((await call(method, "[]")).error, /unsupported/);
  }
  assert.match((await call("supports", "{}")).error, /array/);
  assert.ok((await call("sql.query", "{")).error);
});

test("binary audio needs a page adapter even when the host advertises it", async () => {
  let requests = 0;
  const audio = {
    open() {
      requests++;
    },
    save() {
      requests++;
    },
  };
  const { call } = fixture({ ready: Promise.resolve(), supports: () => true, audio });
  for (const method of ["audio.open", "audio.save"]) {
    assert.equal((await call("supports", JSON.stringify([method]))).json, "false");
    assert.match((await call(method, "[]")).error, /unsupported/);
  }
  assert.equal(requests, 0);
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
  assert.equal((await call("supports", '["ui.onContextChange"]')).json, "false");
  assert.equal((await call("supports", '["browser.tabs.list"]')).json, "true");
  assert.equal((await call("browser.tabs.list", "[]")).json, "[1]");
  bridge.onRun(() => bridge.call("ai.generate", "[]", bridge.finish));
  await assert.rejects(bridge.run("test"), { code: "permission_denied", message: "No" });
});
