import assert from "node:assert/strict";
import { calls, methods, identifier } from "../contract.mjs";
import { checkSwiftStale } from "./swift-stale.mjs";

// Invoke the *named* methods from inside each compiler, not a JS emulation of
// the guest. These are transport sentinels, not real prompts or device inputs.
const values = {
  java: [
    'java.util.Map.of("bytes", java.util.List.of(0, 128, 255))',
    'java.util.Arrays.asList("a", 12, true, null)',
  ],
  kotlin: ['mapOf("bytes" to listOf(0, 128, 255))', 'listOf("a", 12, true, null)'],
  swift: [
    '["bytes": .array([.number(0), .number(128), .number(255)])]',
    '[.text("a"), .number(12), .bool(true), .null]',
  ],
  go: ['map[string]any{"bytes": []int{0,128,255}}', '[]any{"a",12,true,nil}'],
  rust: [
    '&[("bytes", cove::Value::Array(&[cove::Value::Number(0.0),cove::Value::Number(128.0),cove::Value::Number(255.0)]))]',
    '&[cove::Value::Text("a"),cove::Value::Number(12.0),cove::Value::Bool(true),cove::Value::Null]',
  ],
  python: ['{"bytes": [0,128,255]}', '["a",12,True,None]'],
  dart: ['{"bytes": [0,128,255]}', '["a",12,true,null]'],
};
function branch(language, { name, params }) {
  const fn = identifier(language, name);
  const [object, list] = values[language];
  const literals = {
    object: name === "camera.capture" ? object.replace('"bytes"', '"backdrop"') : object,
    list,
    text: '"ai.generate"',
    number: "42.0",
    nullable: { go: "nil", rust: "None", swift: "nil", python: "None" }[language] ?? "null",
  };
  const args = params.map(p => {
    const value = literals[p.kind];
    if (p.optional && language === "rust") return "Some(" + value + ")";
    if (p.optional && language === "go" && p.kind === "text") return "&[]string{" + value + "}[0]";
    return value;
  });
  const input = JSON.stringify("check:" + name);
  const call = `${fn}(${args.join(", ")})`;
  switch (language) {
    case "java":
      return `case ${input} -> Cove.${call};`;
    case "kotlin":
      return `${input} -> Cove.${call}`;
    case "python":
      return `if text == ${input}: return await cove.${call}`;
    case "dart":
      return `if (text == ${input}) return await cove.${call};`;
    case "swift":
      return `if text == ${input} { return await Cove.${call} }`;
    case "go":
      return `case ${input}: cove.${fn}(${[...args, "complete"].join(", ")})`;
    case "rust":
      return `${input} => cove::${fn}(${[...args, "cove::finish_detailed"].join(", ")}),`;
  }
}
export function prepare(language, source) {
  const start = source.match(/^(\s*)(.*["']subscribe["'].*)$/m);
  assert.ok(start, "Missing subscription fixture for " + language);
  return source.replace(
    start[0],
    [...calls.map(m => branch(language, m)), start[2]].map(line => start[1] + line).join("\n"),
  );
}

// A second pass substitutes a deterministic host for device- and grant-
// dependent operations. The first pass uses the actual bundled JS SDK.
function installHost(names) {
  const sdk = {
    ready: Promise.resolve(),
    version: "test",
    sdkVersion: "test-sdk",
    supports: name => name === "ai.generate",
  };
  globalThis.seen = [];
  for (const path of names) {
    const parts = path.split(".");
    const last = parts.pop();
    const group = parts.reduce((o, key) => (o[key] ??= {}), sdk);
    group[last] = (...args) => {
      if (path === "audio.save") {
        if (!(args[0].bytes instanceof ArrayBuffer)) throw Error("Missing audio buffer");
        args[0].bytes = Array.from(new Uint8Array(args[0].bytes));
      }
      if (path === "camera.capture") {
        if (!(args[0].backdrop instanceof Uint8ClampedArray)) throw Error("Missing camera buffer");
        args[0].backdrop = Array.from(args[0].backdrop);
      }
      seen.push([path, args]);
      if (path === "audio.open") return { bytes: new Uint8Array([0, 128, 255]).buffer };
      if (path === "browser.requestSession") return { id: "key", domain: "example.test", close() {} };
      if (path === "sql.dataVersion") return new Promise(resolve => setTimeout(() => resolve("token"), 75));
      return path;
    };
  }
  sdk.actions.thumbnailLimits = { maxBytes: 42 };
  sdk.actions.register = (name, fn) => {
    globalThis[name] = fn;
  };
  sdk.ui.onContextChange = fn => {
    globalThis.notifyContext = fn;
    fn({ width: 1 });
    return () => {
      globalThis.notifyContext = () => {};
    };
  };
  globalThis.cove = sdk;
}
export const stubSource = `(${installHost.toString()})(${JSON.stringify(methods.map(m => m.name))})`;

// Exercise the compiled handler across an asynchronous boundary. Hold its SQL
// reply until the unrelated run finishes, without relying on timer ordering.
async function overlappingAction() {
  const aiStarted = Promise.withResolvers();
  const sqlStarted = Promise.withResolvers();
  const ai = Promise.withResolvers();
  const sql = Promise.withResolvers();
  const { generate } = cove.ai;
  const { dataVersion } = cove.sql;
  cove.ai.generate = () => {
    aiStarted.resolve();
    return ai.promise;
  };
  cove.sql.dataVersion = () => {
    sqlStarted.resolve();
    return sql.promise;
  };
  async function exercise() {
    const run = CoveBridge.run("check:ai.generate");
    await aiStarted.promise;
    const action = globalThis.echo({ text: "sample" }, { id: "test" });
    await sqlStarted.promise;
    ai.resolve("run-ok");
    const result = JSON.parse(await run);
    sql.resolve("action-ok");
    return [result, await action];
  }
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("Concurrent action or run lost its reply")), 5000);
    });
    return await Promise.race([exercise(), timeout]);
  } finally {
    clearTimeout(timer);
    cove.ai.generate = generate;
    cove.sql.dataVersion = dataVersion;
  }
}

export async function conformance(language, frame, run) {
  const special = {
    version: "test",
    sdkVersion: "test-sdk",
    supports: true,
    "actions.thumbnailLimits": { maxBytes: 42 },
    "sql.dataVersion": "token",
    "audio.open": { bytes: [0, 128, 255] },
    "browser.requestSession": { id: "key", domain: "example.test" },
  };
  const expected = [];
  for (const { name, params } of calls) {
    assert.deepEqual(await run("check:" + name), { value: special[name] ?? name }, language + " " + name);
    if (!methods.some(m => m.name === name)) continue;
    const sample = {
      text: "ai.generate",
      nullable: null,
      number: 42,
      list: ["a", 12, true, null],
      object: { [name === "camera.capture" ? "backdrop" : "bytes"]: [0, 128, 255] },
    };
    expected.push([name, params.map(p => sample[p.kind])]);
  }
  assert.deepEqual(await frame.evaluate(() => globalThis.seen), expected);
  assert.deepEqual(await run("subscribe"), { value: true });
  assert.deepEqual(await run("events"), { value: 1 });
  await frame.evaluate(() => globalThis.notifyContext({ width: 2 }));
  assert.deepEqual(await run("events"), { value: 2 });
  const answer = await frame.evaluate(() => globalThis.echo({ text: "sample" }, { id: "test" }));
  assert.deepEqual(answer, { text: "token" });
  assert.deepEqual(await frame.evaluate(overlappingAction), ["run-ok", { text: "action-ok" }]);
  assert.deepEqual(await run("unsubscribe"), { value: true });
  await frame.evaluate(() => globalThis.notifyContext({ width: 3 }));
  assert.deepEqual(await run("events"), { value: 2 });
  if (language === "swift") {
    await checkSwiftStale(run, frame);
    assert.deepEqual(await run("race-action"), { value: "test-sdk" });
    assert.deepEqual(await frame.evaluate(() => globalThis.racingEcho({})), { text: "ready" });
  }
  if (language === "rust") {
    // A synchronous finish discards unstarted registrations and their captured handlers.
    assert.deepEqual(await run("abandon-listeners"), { value: true });
    assert.deepEqual(await run("released"), { value: 2 });
    assert.equal(await frame.evaluate(() => Object.hasOwn(globalThis, "abandoned")), false);
    // A concurrent version reply must leave the registered listener removable.
    assert.deepEqual(await run("race-listener"), { value: "test-sdk" });
    assert.deepEqual(await run("events"), { value: 3 });
    assert.deepEqual(await run("unsubscribe"), { value: true });
    await frame.evaluate(() => globalThis.notifyContext({ width: 4 }));
    assert.deepEqual(await run("events"), { value: 3 });
  }
  if (language === "go") {
    assert.equal((await run("empty-error")).code, "callback_failed");
    assert.deepEqual(await run("delayed"), { value: true });
    await run("check:sql.dataVersion");
    assert.deepEqual(await run("events"), { value: 2 });
  }
  console.log("PASS", language, methods.length, "method routes, callback lifetimes and metadata");
}
