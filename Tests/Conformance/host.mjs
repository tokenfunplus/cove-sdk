import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";

const Ajv = createRequire(new URL("../../js/package.json", import.meta.url))("ajv");
const read = name => JSON.parse(readFileSync(new URL("../../protocol/" + name, import.meta.url)));
export const cases = read("fixtures/cases.json");
const schema = read("desktop-v1.schema.json");
const errors = read("errors.json");
export const spec = read("desktop-v1.json");
const ajv = new Ajv({ strict: true });
const validators = new Map();
export function validate(name, data) {
  if (!validators.has(name)) {
    validators.set(name, ajv.compile({ ...schema, $ref: "#/definitions/" + name }));
  }
  const check = validators.get(name);
  assert.ok(check(data), name + " " + ajv.errorsText(check.errors));
}

export function expected(sample) {
  if (sample.result) return sample.result;
  if (sample.error) return errors.stream[sample.error] ?? errors.unknownStreamError;
  const route = sample.route ?? "generate";
  return errors.overrides[route]?.[sample.status] ?? errors.status[sample.status] ?? errors.unknownStatus;
}

function events(sample) {
  const delta = text => ({ type: "delta", text });
  const done = { type: "done" };
  if (sample.stream === "eof") return [delta("partial")];
  if (sample.stream === "badReset") return [{ ...delta("ok"), reset: null }, done];
  if (sample.error) return [delta("partial"), { type: "error", code: sample.error }];
  if (sample.stream === "exact" || sample.stream === "over") {
    const record = { ...delta("ok"), extra: "" };
    const size = spec.limits.recordBytesExcludingLF + Number(sample.stream === "over");
    const padding = size - Buffer.byteLength(JSON.stringify(record));
    record.extra = "\u00e9".repeat(Math.floor(padding / 2)) + "x".repeat(padding % 2);
    return [record, done];
  }
  return [delta("\u{1f603}"), { ...delta("o"), reset: true }, delta("k"), done];
}

// One isolated host per test. Only the child process receives the synthetic code.
export async function host(sample) {
  const secret = randomBytes(32).toString("base64url");
  const token = randomBytes(32).toString("base64url");
  const seen = [];
  let failure;
  const server = createServer();
  function handle(req, res) {
    serve(req, res).catch(error => {
      failure ??= error;
      res.destroy();
    });
  }
  server.on("request", handle);
  server.on("checkContinue", handle);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  async function serve(req, res) {
    const route = req.url.slice(spec.prefix.length);
    const rule = spec.routes[route];
    assert.ok(rule && req.url.startsWith(spec.prefix), "Unknown endpoint");
    seen.push(route);
    assert.equal(req.method, rule.method);
    assert.ok(!req.headers.origin && !req.headers.cookie);
    const pair = route === "pair";
    for (const [key, value] of Object.entries({ ...spec.headers, ...(pair && spec.pairHeaders) })) {
      assert.equal(req.headers[key.toLowerCase()], value);
    }
    assert.ok(req.headers.authorization === (pair ? undefined : "Bearer " + token), "Authorization mismatch");
    // A wrong status must fail even if the body is a valid success response.
    const replyStatus = sample.route === route ? (sample.replyStatus ?? rule.status) : rule.status;
    const json = (data, status = replyStatus) => {
      if (status === replyStatus && rule.reply) validate(rule.reply, data);
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(data === undefined ? undefined : JSON.stringify(data));
    };
    const error = status => json({ error: { code: "test_error" } }, status);
    const malformed = data => {
      assert.throws(() => validate(rule.reply, data));
      res.writeHead(rule.status, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(data));
    };
    // An early denial may arrive before a large body or on an inventory check.
    if (sample.operation === "upload") {
      if (route === "tools") {
        return sample.status === 401 ? error(401) : json({ capabilities: [], models: [] });
      }
      if (route === "transcribe" && req.headers.expect) {
        if (sample.delay) await wait(sample.delay);
        return error(sample.status);
      }
    }
    if (req.headers.expect) res.writeContinue();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (rule.body) {
      assert.ok(req.headers["content-type"]?.startsWith("application/json"));
      const payload = JSON.parse(Buffer.concat(chunks));
      validate(rule.body, payload);
      if (pair) assert.ok(payload.code === secret, "Incorrect pairing secret");
      if (payload.name) assert.ok(payload.name.startsWith("input."), "File name exposed");
    } else {
      assert.equal(chunks.length, 0);
    }
    if (sample.status && route === (sample.route ?? "generate")) return error(sample.status);
    switch (route) {
      case "pair":
        if ("invalidConfirm" in sample) {
          res.writeHead(rule.status, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ token, confirm: sample.invalidConfirm }));
        }
        return json(sample.legacy ? { token } : { token, confirm: true });
      case "confirm":
        if (sample.loseConfirm) return res.destroy();
        return json();
      case "models":
        if (sample.badModel === "array") return malformed([[{ id: "text", name: "Text" }]]);
        if (sample.badModel)
          return malformed({
            models: [{ id: sample.badModel === "long" ? "x".repeat(256) : "", name: "Text" }],
          });
        return json({ models: [{ id: "text", name: "Text" }] });
      case "tools":
        if (sample.duplicateCapability)
          return malformed({ capabilities: ["ocr", "transcribe", "image", "search", "ocr"], models: [] });
        return sample.legacy
          ? error(404)
          : json({ capabilities: ["ocr", "transcribe", "image", "search"], models: [] });
      case "transcribe":
      case "ocr":
        return json({ text: "ok" });
      case "image":
        return json({ png_base64: "iVBORw0KGgo=" });
      case "search": {
        const hit = { text: "ok", score: 0.7 };
        if ("badPage" in sample) return malformed({ matches: [{ ...hit, page: sample.badPage }] });
        if (sample.tooMany) return malformed({ matches: Array(6).fill(hit) });
        return json({ matches: [hit] });
      }
      case "connection":
        if (sample.loseConfirm) return error(503);
        if (sample.operation === "retry" && seen.filter(r => r === route).length === 1)
          return error(sample.deleteStatus ?? 503);
        return json();
      case "generate": {
        const records = events(sample);
        for (const record of records) {
          if (record.reset === null) assert.throws(() => validate(rule.stream, record));
          else validate(rule.stream, record);
        }
        const data = Buffer.from(records.map(record => JSON.stringify(record)).join("\n"));
        if (sample.truncated) {
          const chunked = sample.truncated === "chunked";
          res.writeHead(rule.status, {
            "Content-Type": "application/x-ndjson",
            Connection: "close",
            ...(chunked ? { "Transfer-Encoding": "chunked" } : { "Content-Length": data.length + 100 }),
          });
          res.write(data);
          if (sample.truncated === "noLF") return res.end();
          if (!chunked) return res.end("\n");
          // Close without sending the terminal zero-length chunk.
          return res.write("\n", () => res.socket?.end());
        }
        res.writeHead(replyStatus, { "Content-Type": "application/x-ndjson" });
        if (sample.stream === "reset") {
          const split = data.indexOf(0xf0) + 1;
          res.write(data.subarray(0, split));
          return setImmediate(() => res.end(data.subarray(split)));
        }
        return res.end(data);
      }
    }
  }

  return {
    code: ["cove1", server.address().port, secret].join("."),
    close() {
      server.close();
      server.closeAllConnections();
      if (failure) throw failure;
    },
    verify() {
      if (failure) throw failure;
      // Check exact request counts, including local rejection after disconnect.
      if (sample.route === "pair") return assert.deepEqual(seen, ["pair"]);
      if ("invalidConfirm" in sample) return assert.deepEqual(seen, ["pair", "connection"]);
      const sequence = sample.legacy ? ["pair"] : ["pair", "confirm"];
      if (sample.route !== "confirm") {
        switch (sample.operation) {
          case "inventory":
            sequence.push("models");
            if (!sample.badModel && sample.route !== "models") sequence.push("tools");
            break;
          case "tools": {
            const routes = ["tools", "ocr", "transcribe", "image", "search"];
            const last = sample.route ?? "search";
            assert.ok(routes.includes(last));
            sequence.push(...routes.slice(0, routes.indexOf(last) + 1));
            break;
          }
          case "retry":
            sequence.push("connection");
            break;
          case "upload":
            sequence.push(seen.includes("tools") ? "tools" : "transcribe");
            break;
          default:
            sequence.push("generate");
        }
      }
      if (expected(sample) !== "disconnected" || sample.operation === "disconnect")
        sequence.push("connection");
      assert.deepEqual(seen, sequence);
    },
  };
}
