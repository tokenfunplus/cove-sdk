import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { inspect } from "node:util";
import { build } from "esbuild";
import { Cove, CoveError } from "@tokenfunplus/cove-sdk/desktop";

const code = "c".repeat(43);
const token = "t".repeat(43);
const prefix = "/api/desktop/v1/";
const chat = { id: "chat", name: "Local chat" };
const modelID = chat.id;
const options = { modelID };
const done = '{"type":"done"}\n';
const delta = (text, reset = false) => JSON.stringify({ type: "delta", text, reset }) + "\n";
const json = (res, value, status = 200) =>
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(value));
const stream = res => res.writeHead(200, { "Content-Type": "application/x-ndjson" });

async function host(t, handle, pair = res => json(res, { token }, 201)) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let text = "";
    req.setEncoding("utf8");
    for await (const chunk of req) text += chunk;
    assert.equal(req.headers.host, "127.0.0.1:" + server.address().port);
    assert.equal(req.headers["x-cove-desktop"], "1");
    for (const field of ["origin", "sec-fetch-site", "cookie"]) assert.equal(req.headers[field], undefined);
    assert.ok(req.url.startsWith(prefix));
    const route = req.url.slice(prefix.length);
    if (text) assert.equal(req.headers["content-type"], "application/json");
    const body = text ? JSON.parse(text) : undefined;
    requests.push({ route, method: req.method, body });
    if (route === "pair") {
      assert.equal(req.method, "POST");
      assert.equal(req.headers["x-cove-pair-confirmation"], "1");
      assert.deepEqual(body, { code });
      assert.equal(req.headers.authorization, undefined);
      return pair(res);
    }
    assert.equal(req.headers.authorization, "Bearer " + token);
    return handle(route, res, body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const pairingCode = "cove1." + server.address().port + "." + code;
  return { requests, pairingCode, connect: () => Cove.connect("  " + pairingCode + "\n") };
}

test("the desktop entry cannot be bundled for a browser", async () => {
  await assert.rejects(
    build({
      stdin: {
        contents: 'import { Cove } from "@tokenfunplus/cove-sdk/desktop"; console.log(Cove);',
        resolveDir: process.cwd(),
      },
      bundle: true,
      platform: "browser",
      write: false,
      logLevel: "silent",
    }),
    /Could not resolve.*cove-sdk\/desktop/,
  );
});

test("redeems one strict code, keeps credentials private and revokes the connection", async t => {
  const server = await host(t, (route, res) => {
    if (route === "models") return json(res, { models: [{ ...chat, vision: true }] });
    if (route === "tools") return res.writeHead(404).end();
    if (route === "connection") return res.writeHead(204).end();
    assert.fail(route);
  });
  const { pairingCode } = server;
  for (const value of [
    "cove1.0." + code,
    "cove1.65536." + code,
    "cove1.127.0.0.1." + code,
    pairingCode.replace("cove1.", "cove1.0"),
    pairingCode.replace("cove1.", "cove2."),
    pairingCode + "x",
    pairingCode.slice(0, -1),
    pairingCode.slice(0, -1) + "/",
    "http://" + pairingCode,
  ])
    await assert.rejects(Cove.connect(value), { code: "invalidCode" });
  await assert.rejects(Cove.connect(pairingCode, { signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.equal(server.requests.length, 0);
  const client = await server.connect();
  assert.equal(JSON.stringify(client), "{}");
  assert.ok(!inspect(client, { showHidden: true }).includes(token));
  assert.deepEqual(await client.models(), [chat]);
  const tools = await client.tools();
  assert.equal(tools.capabilities.size, 0);
  assert.deepEqual(tools.modelsFor("ocr"), []);
  await client.disconnect();
  await assert.rejects(client.models(), { code: "disconnected" });
  assert.deepEqual(
    server.requests.map(r => [r.route, r.method]),
    [
      ["pair", "POST"],
      ["models", "GET"],
      ["tools", "GET"],
      ["connection", "DELETE"],
    ],
  );
});

test("does not follow redirects, accept malformed tokens, or reveal server details", async t => {
  for (const reply of [
    res => res.writeHead(307, { Location: prefix + "pair-redirect" }).end(),
    res => json(res, { token: token + "!" }, 201),
    res => json(res, { token: token + "\n" }, 201),
    res => res.writeHead(201, { "content-type": "application/json" }).end('{"token":"' + token + '",'),
    res => json(res, { token, note: "x".repeat(1024) }, 201),
    res => json(res, { message: code }, 401),
  ]) {
    const server = await host(t, () => assert.fail("Unexpected redirect"), reply);
    await assert.rejects(server.connect(), error => {
      assert.ok(error instanceof CoveError);
      assert.ok(!inspect(error).includes(token) && !inspect(error).includes(code));
      return true;
    });
    assert.equal(server.requests.length, 1);
  }
});

test("streams whole snapshots across split UTF-8 sequences and model resets", async t => {
  const prompt = "\u{1F6F6}".repeat(12000);
  const server = await host(t, async (route, res, body) => {
    assert.equal(route, "generate");
    assert.deepEqual(body, { model_id: modelID, prompt });
    const bytes = Buffer.from(delta("a\u{1F6F6}"));
    const index = bytes.indexOf(0xf0) + 1;
    stream(res).write(bytes.subarray(0, index));
    await setImmediate();
    res.write(bytes.subarray(index));
    res.end(delta("b") + delta("new", true) + delta("!") + done);
  });
  const client = await server.connect();
  const updates = [];
  const answer = await client.generateLocal(prompt, {
    modelID,
    onUpdate: async text => {
      await setImmediate();
      updates.push(text);
    },
  });
  assert.equal(answer, "new!");
  assert.deepEqual(updates, ["a\u{1F6F6}", "a\u{1F6F6}b", "new", "new!"]);
});

test("a partial, empty, invalid or oversized stream never resolves", async t => {
  const bad = [
    delta("partial"),
    done,
    delta(" ") + done,
    delta("partial") + '{"type":"error"}\n' + done,
    delta("partial") + '{"type":"other"}\n' + done,
    delta("partial") + '{"type":"delta","text":"bad","reset":"true"}\n' + done,
    delta("valid") + "bad\n" + done,
    delta("a".repeat((128 << 10) + 1)) + done,
    delta("\ud800") + done,
    "x".repeat((1 << 20) + 1),
    Buffer.from([255, 10]),
  ];
  const server = await host(t, (_, res) =>
    bad.length ? stream(res).end(bad.shift()) : json(res, { text: "wrong mime" }),
  );
  const client = await server.connect();
  const count = bad.length + 1;
  for (let i = 0; i < count; i++)
    await assert.rejects(client.generateLocal("prompt", options), { code: "incomplete" });
});

test(
  "cancellation closes a running request before or after headers and leaves the grant usable",
  { timeout: 5000 },
  async t => {
    const cancelled = [];
    const received = [];
    const server = await host(t, (route, res) => {
      if (route === "models") return json(res, { models: [chat] });
      cancelled.push(once(res, "close"));
      if (route === "generate") stream(res).write(delta("partial"));
      else received.shift()();
    });
    const client = await server.connect();
    const before = new AbortController();
    const started = new Promise(resolve => received.push(resolve));
    const image = client.generateImage("icon", { modelID, signal: before.signal });
    await started;
    before.abort();
    await assert.rejects(image, { name: "AbortError" });
    const during = new AbortController();
    await assert.rejects(
      client.generateLocal("prompt", { modelID, signal: during.signal, onUpdate: () => during.abort() }),
      { name: "AbortError" },
    );
    const paused = new AbortController();
    await assert.rejects(
      client.generateLocal("prompt", {
        modelID,
        signal: paused.signal,
        onUpdate: () => {
          paused.abort();
          return new Promise(() => {});
        },
      }),
      { name: "AbortError" },
    );
    await Promise.all(cancelled);
    assert.equal(cancelled.length, 3);
    assert.deepEqual(await client.models(), [chat]);
  },
);

test("reports supported scopes, sends only file content and format, and returns local tool results", async t => {
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  const matches = [
    { text: "paragraph", score: 0.6, page: 2 },
    { text: "also relevant", score: 0.1 },
  ];
  const server = await host(t, (route, res) => {
    switch (route) {
      case "tools":
        return json(res, {
          capabilities: ["ocr", "transcribe", "image", "search", "future"],
          models: [{ id: "reader", name: "Read", capability: "ocr" }],
        });
      case "ocr":
        return json(res, { text: "From a page" });
      case "transcribe":
        return json(res, { text: "From audio" });
      case "image":
        return json(res, { png_base64: png.toString("base64") });
      case "search":
        return json(res, { matches });
      default:
        assert.fail(route);
    }
  });
  const client = await server.connect();
  const tools = await client.tools();
  assert.deepEqual([...tools.capabilities].sort(), ["image", "ocr", "search", "transcribe"]);
  assert.deepEqual(tools.modelsFor("ocr"), [{ id: "reader", name: "Read" }]);
  assert.deepEqual(tools.modelsFor("search"), []);
  const data = new Uint8Array([123, 1, 2, 3, 4, 255]).subarray(1, 5);
  assert.equal(
    await client.recognizeText(data, { modelID: "reader", name: "/private/secret.PNG" }),
    "From a page",
  );
  assert.equal(
    await client.transcribe(data, { modelID: "speech", name: "private.WAV", language: "zh" }),
    "From audio",
  );
  assert.deepEqual(await client.generateImage("icon", { modelID: "paint" }), png);
  assert.deepEqual(
    await client.searchDocument(data, { modelID: "embedding", name: "memo.pdf", query: "query" }),
    matches,
  );
  const data_base64 = "AQIDBA==";
  assert.deepEqual(server.requests.slice(2), [
    { route: "ocr", method: "POST", body: { model_id: "reader", name: "input.png", data_base64 } },
    {
      route: "transcribe",
      method: "POST",
      body: { model_id: "speech", name: "input.wav", data_base64, language: "zh" },
    },
    { route: "image", method: "POST", body: { model_id: "paint", prompt: "icon" } },
    {
      route: "search",
      method: "POST",
      body: { model_id: "embedding", name: "input.pdf", data_base64, query: "query" },
    },
  ]);
});

test("bad inputs are rejected before sending any file or starting a model", async t => {
  const server = await host(t, () => assert.fail("Unexpected request"));
  const client = await server.connect();
  const data = new Uint8Array([1]);
  await assert.rejects(client.generateLocal("a".repeat(12001), options), { code: "invalidPrompt" });
  await assert.rejects(client.generateLocal("prompt", { modelID: "" }), { code: "modelUnavailable" });
  await assert.rejects(client.generateImage("a".repeat(1001), options), { code: "invalidImagePrompt" });
  await assert.rejects(client.generateImage("   ", options), { code: "invalidImagePrompt" });
  await assert.rejects(client.searchDocument(data, { modelID, name: "memo.txt", query: "x".repeat(401) }), {
    code: "invalidQuery",
  });
  await assert.rejects(client.searchDocument(data, { modelID, name: "memo.png", query: "x" }), {
    code: "invalidFile",
  });
  await assert.rejects(client.recognizeText(new Uint8Array((4 << 20) + 1), { modelID, name: "memo.jpg" }), {
    code: "invalidFile",
  });
  await assert.rejects(client.recognizeText(data, { modelID, name: "memo.exe" }), { code: "invalidFile" });
  await assert.rejects(client.transcribe(data, { modelID, name: "memo.wav", language: "unknown" }), {
    code: "invalidFile",
  });
  await assert.rejects(client.transcribe(new Uint8Array((16 << 20) + 1), { modelID, name: "memo.wav" }), {
    code: "invalidFile",
  });
  await assert.rejects(client.transcribe(new Uint8Array(), { modelID, name: "memo.wav" }), {
    code: "invalidFile",
  });
  assert.equal(server.requests.length, 1);
});

test("rejects malformed tool responses and ignores ungranted model entries", async t => {
  const server = await host(t, (route, res) => {
    switch (route) {
      case "tools":
        return json(res, {
          capabilities: ["image"],
          models: [{ id: "reader", name: "Read", capability: "ocr" }],
        });
      case "models":
        return json(res, { models: [{ id: "incomplete" }] });
      case "ocr":
        return json(res, { text: null });
      case "image":
        return json(res, { png_base64: "invalid" });
      case "search":
        return json(res, { matches: [{ text: "hit", score: 1, page: -1 }] });
      default:
        assert.fail(route);
    }
  });
  const client = await server.connect();
  const data = new Uint8Array([1]);
  assert.deepEqual((await client.tools()).modelsFor("ocr"), []);
  await assert.rejects(client.models(), { code: "unavailable" });
  await assert.rejects(client.recognizeText(data, { modelID, name: "memo.png" }), {
    code: "processingFailed",
  });
  await assert.rejects(client.generateImage("icon", options), { code: "processingFailed" });
  await assert.rejects(client.searchDocument(data, { modelID, name: "memo.pdf", query: "q" }), {
    code: "processingFailed",
  });
});

test("maps service errors without including private response bodies", async t => {
  let status;
  const server = await host(t, (_, res) => json(res, { message: token }, status));
  const client = await server.connect();
  for (const [value, reason] of [
    [400, "invalidImagePrompt"],
    [403, "permissionDenied"],
    [409, "busy"],
    [422, "modelUnavailable"],
    [502, "processingFailed"],
    [503, "unavailable"],
    [401, "disconnected"],
  ]) {
    status = value;
    await assert.rejects(client.generateImage("test", options), error => {
      assert.ok(error instanceof CoveError);
      assert.equal(error.code, reason);
      assert.ok(!inspect(error).includes(token));
      return true;
    });
  }
});

test("confirms a reserved grant before use and releases it if confirmation fails", async t => {
  for (const status of [204, 200, 400, 503]) {
    const server = await host(
      t,
      (route, res) => res.writeHead(route === "confirm" ? status : 204).end(),
      res => json(res, { token, confirm: true }, 201),
    );
    if (status === 204) {
      const client = await server.connect();
      await client.disconnect();
    } else {
      await assert.rejects(server.connect(), { code: "unavailable", codeConsumed: true });
    }
    assert.deepEqual(server.requests.slice(1), [
      { route: "confirm", method: "POST", body: undefined },
      { route: "connection", method: "DELETE", body: undefined },
    ]);
  }
});

test("cancelling an in-flight pair or confirmation still revokes the grant", async t => {
  for (const stage of ["pair", "confirm", "legacy"]) {
    const controller = new AbortController();
    const server = await host(
      t,
      (route, res) => {
        if (route === "confirm") controller.abort();
        res.writeHead(204).end();
      },
      res => {
        if (stage !== "confirm") controller.abort();
        json(res, stage === "legacy" ? { token } : { token, confirm: true }, 201);
      },
    );
    await assert.rejects(Cove.connect(server.pairingCode, { signal: controller.signal }), {
      name: "AbortError",
    });
    assert.deepEqual(
      server.requests.map(r => r.route),
      stage === "confirm" ? ["pair", "confirm", "connection"] : ["pair", "connection"],
    );
  }
});

test(
  "disconnect cancels buffered updates and paused callbacks, and coalesces revocation",
  { timeout: 5000 },
  async t => {
    for (const paused of [true, false]) {
      const server = await host(t, (route, res) => {
        if (route === "generate") return stream(res).end(delta("one") + delta("two") + done);
        res.writeHead(204).end();
      });
      const client = await server.connect();
      const updates = [];
      let closing;
      const result = client.generateLocal("prompt", {
        modelID,
        onUpdate: text => {
          updates.push(text);
          closing = Promise.all([client.disconnect(), client.disconnect()]);
          return paused ? new Promise(() => {}) : closing;
        },
      });
      await assert.rejects(result, { code: "disconnected" });
      await closing;
      await client.disconnect();
      await assert.rejects(client.models(), { code: "disconnected" });
      assert.deepEqual(updates, ["one"]);
      assert.deepEqual(
        server.requests.map(r => r.route),
        ["pair", "generate", "connection"],
      );
    }
  },
);

test("revocation invalidates the grant and transient DELETE failures only allow retrying DELETE", async t => {
  for (const event of [true, false]) {
    const server = await host(t, (_, res) =>
      event
        ? stream(res).end(delta("partial") + '{"type":"error","code":"disconnected"}\n')
        : res.writeHead(401).end(),
    );
    const client = await server.connect();
    await assert.rejects(client.generateLocal("prompt", options), { code: "disconnected" });
    await assert.rejects(client.tools(), { code: "disconnected" });
    await client.disconnect();
    assert.equal(server.requests.length, 2);
  }
  let status = 503;
  const server = await host(t, (_, res) => res.writeHead(status).end());
  const client = await server.connect();
  await assert.rejects(client.disconnect(), { code: "unavailable" });
  await assert.rejects(client.models(), { code: "disconnected" });
  status = 401;
  await client.disconnect();
  await client.disconnect();
  assert.deepEqual(
    server.requests.map(r => r.route),
    ["pair", "connection", "connection"],
  );
});

test("NDJSON byte limits count complete UTF-8 records without LF and the whole stream with LF", async t => {
  const line = delta("hi", true);
  const padding = " ".repeat((1 << 20) - Buffer.byteLength(line));
  const record = padding + line;
  const cases = [
    " " + record + done,
    "  " + record + done,
    JSON.stringify({ type: "delta", text: "hi", meta: "\u00e9".repeat(600000) }) + "\n" + done,
    record.repeat(7) + record.slice(done.length) + done,
    record.repeat(7) + record.slice(done.length - 1) + done,
  ];
  const server = await host(t, (_, res) => stream(res).end(cases.shift()));
  const client = await server.connect();
  assert.equal(await client.generateLocal("prompt", options), "hi");
  await assert.rejects(client.generateLocal("prompt", options), { code: "incomplete" });
  await assert.rejects(client.generateLocal("prompt", options), { code: "incomplete" });
  assert.equal(await client.generateLocal("prompt", options), "hi");
  await assert.rejects(client.generateLocal("prompt", options), { code: "incomplete" });
});

test("large uploads honor early denials and send once to both modern and legacy hosts", async t => {
  const data = new Uint8Array(1 << 20);
  const server = createServer((req, res) => {
    req.resume();
    json(res, { token }, 201);
  });
  let mode;
  let received = 0;
  server.on("checkContinue", (req, res) => {
    assert.equal(req.headers.expect, "100-continue");
    req.on("data", chunk => {
      received += chunk.length;
    });
    if (typeof mode === "number") return res.writeHead(mode).end();
    if (mode === "continue") res.writeContinue();
    req.on("end", () => json(res, { text: "ok" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const client = await Cove.connect("cove1." + server.address().port + "." + code);
  const upload = () => client.transcribe(data, { modelID, name: "audio.wav" });
  for (mode of ["continue", "legacy"]) {
    received = 0;
    assert.equal(await upload(), "ok");
    assert.equal(
      received,
      Buffer.byteLength(
        JSON.stringify({
          model_id: modelID,
          name: "input.wav",
          data_base64: Buffer.from(data).toString("base64"),
          language: "",
        }),
      ),
    );
  }
  received = 0;
  for (const [status, reason] of [
    [403, "permissionDenied"],
    [409, "busy"],
    [401, "disconnected"],
  ]) {
    mode = status;
    await assert.rejects(upload(), { code: reason });
  }
  assert.equal(received, 0);
});
