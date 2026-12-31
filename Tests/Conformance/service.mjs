// Optional check against a built Local Service. No installed models or saved user data needed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { spec, validate } from "./host.mjs";

test("Cove Local Service / desktop v1", { timeout: 30000 }, async t => {
  const data = await mkdtemp(join(tmpdir(), "cove-desktop-contract-"));
  const child = spawn(process.env.COVE_BINARY, ["--control-token", randomUUID()], {
    env: { ...process.env, COVE_DATA_DIR: data },
    stdio: ["ignore", "pipe", "ignore"],
  });
  const exited = once(child, "close");
  t.after(async () => {
    child.kill();
    await exited.catch(() => {});
    await rm(data, { recursive: true, force: true });
  });
  const lines = createInterface({ input: child.stdout });
  const [line] = await Promise.race([
    once(lines, "line", { signal: t.signal }),
    exited.then(() => {
      throw new Error("Local Service exited before startup");
    }),
  ]);
  const { url, launch_token } = JSON.parse(line);
  assert.equal(new URL(url).hostname, "127.0.0.1");
  const request = (path, options) => fetch(url + path, { ...options, redirect: "manual", signal: t.signal });
  const launch = await request("/launch?token=" + encodeURIComponent(launch_token));
  const session = new URLSearchParams(launch.headers.get("location").split("#")[1]).get("cove-session");
  assert.ok(session);
  const headers = { Origin: url, "X-Cove-Session-Token": session, "Content-Type": "application/json" };
  headers["X-Cove-CSRF-Token"] = (await (await request("/api/session", { headers })).json()).csrf_token;
  const connections = "/api/desktop-connections";
  const grants = async () => (await request(connections, { headers })).json();

  for (const confirm of [true, false]) {
    const issue = await request(connections, {
      method: "POST",
      headers,
      body: JSON.stringify({ label: "Conformance", capabilities: [] }),
    });
    assert.ok(issue.ok);
    const { code } = await issue.json();
    const pair = { code: code.split(".")[2] };
    let token;
    async function call(route, body, status) {
      const rule = spec.routes[route];
      if (rule.body) validate(rule.body, body);
      const res = await request(spec.prefix + route, {
        method: rule.method,
        headers: {
          ...spec.headers,
          ...(body && { "Content-Type": "application/json" }),
          ...(route === "pair" ? confirm && spec.pairHeaders : { Authorization: "Bearer " + token }),
        },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, status ?? rule.status, route);
      if (!status && rule.reply) {
        const result = await res.json();
        validate(rule.reply, result);
        return result;
      }
      await res.body?.cancel();
    }
    const reply = await call("pair", pair);
    token = reply.token;
    assert.equal(reply.confirm, confirm || undefined);
    await call("pair", pair, 401);
    if (confirm) {
      await call("models", undefined, 401);
      await call("confirm");
      const [grant] = await grants();
      await call("confirm");
      assert.equal((await grants())[0].expires_at, grant.expires_at);
    }
    await call("models");
    const tools = await call("tools");
    assert.deepEqual(tools.capabilities, []);
    await call("generate", { model_id: "missing", prompt: "example" }, 422);
    await call("ocr", { model_id: "missing", name: "input.png", data_base64: "AA==" }, 403);
    await call("connection");
    await call("tools", undefined, 401);
    assert.equal((await grants()).length, 0);
  }
});
