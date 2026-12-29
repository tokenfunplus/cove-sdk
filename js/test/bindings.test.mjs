import { strict as assert } from "node:assert";
import { test } from "node:test";
import { cove, getCove } from "@tokenfunplus/cove-sdk";
import { createMockCove } from "@tokenfunplus/cove-sdk/mock";

test("ESM import is inert until a host is available and never installs a replacement", async t => {
  assert.throws(getCove, /Load .*cove-sdk.js/);
  assert.throws(() => cove.ready, /createMockCove/);
  const sdk = createMockCove({ handlers: { "ai.generateLocal": prompt => "Summary of " + prompt } });
  globalThis.window = Object.freeze({ cove: sdk });
  t.after(() => {
    delete globalThis.window;
  });
  assert.equal(getCove(), sdk);
  assert.equal(cove.ready, sdk.ready);
  assert.equal(await cove.ai.generateLocal("notes"), "Summary of notes");
  assert.throws(() => {
    cove.version = "fake";
  }, TypeError);
});

test("mock handlers receive original arguments, preserve cancellation and reject unsupported methods", async () => {
  const calls = [];
  const mock = createMockCove({
    handlers: {
      "sql.query": (...args) => {
        calls.push(args);
        return [{ id: 1 }];
      },
      "files.open": async () => null,
      "web.readPage": () => {
        throw new Error("Declined");
      },
    },
  });
  await mock.ready;
  assert.equal(mock.supports("sql.query"), true);
  assert.equal(mock.supports("files.save"), false);
  assert.equal(mock.supports("other.unknown"), false);
  assert.deepEqual(await mock.sql.query("SELECT ?", [1]), [{ id: 1 }]);
  assert.deepEqual(calls, [["SELECT ?", [1]]]);
  assert.equal(await mock.files.open(), null);
  await assert.rejects(mock.files.save({ name: "test", text: "" }), /files.save/);
  await assert.rejects(mock.web.readPage({ url: "https:\/\/example.org" }), /Declined/);
  assert.equal(createMockCove().supports("sql.query"), false);
});

test("surface changes notify listeners and limit mock methods", async () => {
  const mock = createMockCove({
    handlers: {
      "camera.capture": () => null,
      "local.table": () => null,
      "ui.setInlineHeight": () => ({ ok: true }),
      "sql.query": () => [],
    },
  });
  const seen = [];
  const stop = mock.ui.onContextChange(value => seen.push(value.surface));
  assert.equal(mock.supports("ui.setInlineHeight"), false);
  assert.equal(mock.supports("camera.capture"), true);
  mock.mock.setContext({ surface: "inline" });
  assert.equal(mock.supports("ui.setInlineHeight"), true);
  await assert.rejects(mock.sql.query("SELECT 1"), /unavailable/);
  assert.equal(mock.supports("local.table"), false);
  mock.mock.setContext({ surface: "panel", phone: true });
  assert.equal(mock.supports("sql.query"), true);
  await assert.rejects(mock.camera.capture(), /unavailable/);
  stop();
  mock.mock.setContext({ phone: false });
  assert.deepEqual(seen, ["page", "inline", "panel"]);
  assert.equal(mock.supports("local.table"), true);
});

test("mock Chrome setup is available only on desktop pages", async () => {
  const mock = createMockCove({ handlers: { "ui.openChromeSetup": () => ({ ok: true }) } });
  assert.equal(mock.supports("ui.openChromeSetup"), true);
  assert.deepEqual(await mock.ui.openChromeSetup(), { ok: true });
  mock.mock.setContext({ surface: "panel" });
  assert.equal(mock.supports("ui.openChromeSetup"), false);
  await assert.rejects(mock.ui.openChromeSetup(), /unavailable/);
  mock.mock.setContext({ surface: "page" });
  assert.equal(mock.supports("ui.openChromeSetup"), true);
  assert.deepEqual(await mock.ui.openChromeSetup(), { ok: true });
  mock.mock.setContext({ phone: true, connected: true });
  assert.equal(mock.supports("ui.openChromeSetup"), false);
});

test("paired mock keeps camera, editing and export permissions separate", async () => {
  const calls = [];
  const mock = createMockCove({
    context: { phone: true, connected: true, camera: true, phoneCanEdit: false },
    handlers: {
      "camera.capture": options => {
        calls.push(options);
        return null;
      },
      "media.get": () => null,
      "media.put": () => ({ id: "copy", bytes: 1, used: 1, limit: 10, count: 1 }),
      "media.export": () => ({ downloaded: true }),
      "media.remove": () => ({ removed: true }),
    },
  });
  assert.equal(await mock.camera.capture(), null);
  assert.equal(mock.supports("media.put"), false);
  assert.equal(await mock.media.get({ id: "missing" }), null);
  const burst = { count: 3, timerSeconds: 10, look: { grain: 40 }, highResolution: true };
  await assert.rejects(mock.camera.capture(burst), /one photo/);
  mock.mock.setContext({ cameraLooks: true, phoneCanEdit: true });
  await assert.rejects(mock.camera.capture({ count: 2 }), /one or three/);
  await assert.rejects(mock.camera.capture({ mirror: true }), /one or three/);
  await mock.camera.capture(burst);
  assert.deepEqual(calls, [undefined, burst]);
  assert.equal(mock.supports("media.put"), true);
  assert.equal(mock.supports("media.remove"), false);
  mock.mock.setContext({ camera: false, phoneCanEdit: false });
  assert.equal(mock.supports("camera.capture"), false);
  assert.equal(mock.supports("media.put"), false);
  assert.equal(mock.supports("media.export"), true);
});

test("mock actions are scoped to a single instance", async () => {
  const one = createMockCove();
  one.actions.register("show", async input => ({ text: input.message }));
  assert.throws(() => one.actions.register("show", () => {}), /once/);
  assert.deepEqual(await one.mock.invoke("show", { message: "hello" }), { text: "hello" });
  await assert.rejects(createMockCove().mock.invoke("show"), /not registered/);
  one.mock.setContext({ surface: "inline" });
  await assert.rejects(one.mock.invoke("show"), /inline/);
});

test("ESM bindings adapt legacy phone acknowledgements without mutating the host", async t => {
  const calls = [];
  const original = Object.freeze({
    ui: Object.freeze({
      toast: async message => {
        calls.push(message);
        return true;
      },
    }),
    speech: Object.freeze({ stop: async () => false }),
  });
  globalThis.window = Object.freeze({ cove: original, covePhonePort: new MessageChannel().port1 });
  t.after(() => {
    window.covePhonePort.close();
    delete globalThis.window;
  });
  const bound = getCove();
  assert.equal(getCove(), bound);
  assert.equal(cove.ui, bound.ui);
  assert.deepEqual(await cove.ui.toast("Saved"), { ok: true });
  assert.deepEqual(await bound.speech.stop(), { stopped: false });
  assert.deepEqual(calls, ["Saved"]);
  assert.equal(window.cove, original);
  assert.equal(await original.speech.stop(), false);
});

test("mock validates roles and automatic speech before invoking handlers", async () => {
  const calls = [];
  const mock = createMockCove({
    context: { modelRoles: ["editor"] },
    handlers: {
      "ai.generate": (prompt, options) => {
        calls.push(options.role);
        return prompt;
      },
      "speech.speak": () => {
        calls.push("speak");
        return { started: true };
      },
      "speech.read": () => {
        calls.push("read");
        return { accepted: true };
      },
    },
  });
  await assert.rejects(mock.ai.generate("test", { role: "unknown" }), /Unknown model role/);
  await assert.rejects(mock.speech.read({ text: "test", role: "unknown" }), /Unknown model role/);
  await assert.rejects(mock.speech.read({ text: "test", autoplay: true }), /automatic reading/);
  await assert.rejects(
    mock.speech.speak({ text: "test", language: "en", autoplay: true }),
    /automatic reading/,
  );
  assert.deepEqual(calls, []);
  assert.equal(await mock.ai.generate("test", { role: "editor" }), "test");
  mock.mock.setContext({ modelRoles: [] });
  await assert.rejects(mock.ai.generate("test", { role: "editor" }), /Unknown model role/);
  assert.deepEqual(calls, ["editor"]);
});

test("mock uses the current device for OCR and blocks offline phone requests without replay", async () => {
  const images = [];
  let writes = 0;
  const mock = createMockCove({
    handlers: {
      "sql.execute": () => ++writes,
      "files.open": () => null,
      "images.extractText": options => {
        images.push(options);
        return null;
      },
    },
  });
  const input = { image: "example" };
  await mock.images.extractText(input);
  assert.deepEqual(images, [undefined]);
  mock.mock.setContext({ phone: true, connected: false });
  assert.equal(mock.supports("sql.execute"), true);
  assert.equal(mock.supports("files.open"), false);
  await assert.rejects(mock.sql.execute("DELETE FROM notes"), /Connection interrupted/);
  await assert.rejects(mock.images.extractText(input), /Connection interrupted/);
  mock.mock.setContext({ connected: true });
  assert.equal(writes, 0);
  await mock.sql.execute("DELETE FROM notes");
  assert.equal(writes, 1);
  await mock.images.extractText(input);
  assert.deepEqual(images, [undefined, input]);
  mock.mock.setContext({ phone: false });
  assert.equal(mock.supports("files.open"), true);
});

test("a failed initial notification does not leave a listener or remove an earlier one", () => {
  const mock = createMockCove();
  let calls = 0;
  let fail = true;
  const listener = () => {
    calls++;
    if (fail) throw new Error("Initialization failed");
  };
  assert.throws(() => mock.ui.onContextChange(listener), /Initialization failed/);
  mock.mock.setContext({ width: 10 });
  assert.equal(calls, 1);
  fail = false;
  const unsubscribe = mock.ui.onContextChange(listener);
  fail = true;
  assert.throws(() => mock.ui.onContextChange(listener), /Initialization failed/);
  fail = false;
  mock.mock.setContext({ width: 20 });
  assert.equal(calls, 4);
  unsubscribe();
  mock.mock.setContext({ width: 30 });
  assert.equal(calls, 4);
});

test("mock exposes tab approvals only in writable desktop panels", async () => {
  const mock = createMockCove({
    handlers: {
      "browser.tabs.list": () => ({ ok: false, cancelled: true }),
      "browser.tabs.prepare": ({ token }) => ({ ok: true, approval: token }),
      "browser.tabs.commit": () => ({ ok: true, mode: "home", dismissed: true }),
    },
  });
  assert.equal(mock.supports("browser.tabs.list"), false);
  assert.ok(Object.isFrozen(mock.browser.tabs));
  mock.mock.setContext({ surface: "panel" });
  assert.deepEqual(await mock.browser.tabs.list(), { ok: false, cancelled: true });
  const { approval } = await mock.browser.tabs.prepare({ token: "choice", action: "dismiss", ids: [] });
  assert.deepEqual(await mock.browser.tabs.commit({ approval }), { ok: true, mode: "home", dismissed: true });
  mock.mock.setContext({ readOnly: true });
  await assert.rejects(mock.browser.tabs.commit({ approval }), /unavailable/);
  mock.mock.setContext({ readOnly: false, phone: true });
  assert.equal(mock.supports("browser.tabs.list"), false);
});

test("mock checks audio buffers, connected export formats and camera reference support", async () => {
  const mock = createMockCove({
    context: { mediaExportFormats: ["video/mp4"] },
    handlers: {
      "audio.open": () => null,
      "audio.save": () => ({ downloaded: true }),
      "camera.capture": () => null,
      "media.export": () => ({ downloaded: false }),
    },
  });
  assert.equal(mock.supports("media.supportsExport"), true);
  assert.equal(mock.media.supportsExport("VIDEO/MP4"), true);
  assert.equal(mock.media.supportsExport("video/webm"), false);
  assert.equal(await mock.audio.open(), null);
  await assert.rejects(mock.audio.save({ name: "take.wav", bytes: new ArrayBuffer(44) }), /WAV/);
  const reference = { width: 1, height: 1, pixels: new Uint8ClampedArray(4), opacity: 15 };
  await assert.rejects(mock.camera.capture({ reference }), /reference frames/);
  mock.mock.setContext({ cameraReference: true, camera: true, phone: true, connected: true });
  assert.equal(mock.media.supportsExport("video/mp4"), true);
  assert.equal(await mock.camera.capture({ reference }), null);
  await assert.rejects(mock.audio.open(), /unavailable/);
  mock.mock.setContext({ connected: false });
  assert.equal(mock.media.supportsExport("video/mp4"), false);
});

test("mock remembers configured export formats across read-only views", () => {
  const formats = ["video/mp4"];
  const mock = createMockCove({
    context: { mediaExportFormats: formats },
    handlers: { "media.export": () => ({ downloaded: true }) },
  });
  mock.mock.setContext({ surface: "inline" });
  assert.equal(mock.supports("media.supportsExport"), false);
  assert.equal(mock.ui.getContext().mediaExportFormats, undefined);
  formats.length = 0;
  mock.mock.setContext({ surface: "page" });
  assert.equal(mock.media.supportsExport("video/mp4"), true);
  mock.mock.setContext({ surface: "inline", mediaExportFormats: ["video/webm"] });
  mock.mock.setContext({ surface: "panel" });
  assert.equal(mock.media.supportsExport("video/mp4"), false);
  assert.equal(mock.media.supportsExport("video/webm"), true);
  mock.mock.setContext({ mediaExportFormats: undefined });
  mock.mock.setContext({ width: 500 });
  assert.equal(mock.supports("media.supportsExport"), false);
});

test("mock chat edits consume only the latest editable selection once", async () => {
  const pending = Promise.withResolvers();
  const mock = createMockCove({
    context: { surface: "panel" },
    handlers: {
      "chat.updateReply": text => (text === "old" ? pending.promise : { ok: true, selectionId: text.trim() }),
    },
  });
  assert.equal(mock.supports("chat.updateReply"), false);
  mock.mock.setContext({ suggestedText: { origin: "answer", text: "read this", placement: "chat" } });
  assert.equal(mock.supports("chat.updateReply"), true);
  mock.actions.register("chat.edit", async (_, reviewed) => {
    assert.ok(Object.isFrozen(reviewed));
    return { text: reviewed.label };
  });
  const old = mock.chat.updateReply("old");
  const { selectionId } = await mock.chat.updateReply(" read this ", " this ");
  pending.resolve({ ok: true, selectionId: "old" });
  await old;
  await assert.rejects(mock.mock.invoke("chat.edit", {}, "old"), /selection changed/);
  assert.deepEqual(await mock.mock.invoke("chat.edit", {}, selectionId), { text: "this" });
  await assert.rejects(mock.mock.invoke("chat.edit", {}, selectionId), /selection changed/);
  const options = { editable: false };
  const draft = mock.chat.updateReply("draft", undefined, options);
  options.editable = true;
  await draft;
  await assert.rejects(mock.mock.invoke("chat.edit", {}, "draft"), /selection changed/);
});
