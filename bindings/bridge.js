// All language SDKs call the page's existing host API. No transport or permissions are duplicated.
(() => {
  "use strict";
  let register, failStartup, pending, callbackRun, terminal, receiveEvent;
  let sequence = 0;
  const nextId = () => (sequence = (sequence % 0x7fffffff) + 1);
  const subscriptions = new Map();
  const replies = new Map();
  const registered = new Promise((resolve, reject) => {
    register = resolve;
    failStartup = reject;
  });
  const ready = Promise.all([cove.ready, registered]).then(([, handler]) => handler);

  function failure(message, code) {
    return Object.assign(new Error(message || "App callback failed."), { code });
  }

  function lookup(method) {
    if (typeof method !== "string") return;
    const parts = method.split(".");
    if (parts.length !== 2 && !(parts.length === 3 && method.startsWith("browser.tabs."))) return;
    let owner = cove;
    for (const name of parts.slice(0, -1)) {
      if (!owner || !Object.hasOwn(owner, name)) return;
      owner = owner[name];
    }
    const key = parts.at(-1);
    if (owner && Object.hasOwn(owner, key) && typeof owner[key] === "function") return owner[key].bind(owner);
  }

  // JSON has no binary type. Keep all bytes, including zero, and rebuild the exact
  // buffer type required by the host. Go also encodes []byte as Base64.
  function bytes(value) {
    if (typeof value === "string") {
      try {
        if (Uint8Array.fromBase64) return Uint8Array.fromBase64(value);
        const binary = atob(value);
        const data = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) data[i] = binary.charCodeAt(i);
        return data;
      } catch {}
    }
    if (Array.isArray(value) && value.every(n => Number.isInteger(n) && n >= 0 && n <= 255))
      return Uint8Array.from(value);
    throw failure("Expected an array of bytes or Base64.", "invalid_arguments");
  }

  function onContextChange(handler, id = nextId()) {
    if (subscriptions.has(id) || typeof handler !== "function")
      throw failure("Invalid context listener.", "invalid_arguments");
    const stop = cove.ui.onContextChange(context => withRun(undefined, handler, JSON.stringify(context)));
    subscriptions.set(id, stop);
    return id;
  }

  function offContextChange(id) {
    const stop = subscriptions.get(id);
    if (!stop) return;
    subscriptions.delete(id);
    stop();
  }

  function respond(id, result, error, code) {
    const reply = replies.get(id);
    if (!reply) return;
    replies.delete(id);
    clearTimeout(reply.timer);
    if (error || code) return reply.reject(failure(error, code || "callback_failed"));
    try {
      reply.resolve(JSON.parse(result));
    } catch {
      reply.reject(failure("Expected a JSON action result.", "invalid_result"));
    }
  }

  // Cove pauses every action in the frame during a foreground review. The
  // bridge's orphan cleanup must also pause, including for sequential reviews.
  // Each request still has its own deadline in the JS SDK.
  let reviews = 0;
  const reviewMethods = new Set([
    "speech.transcribe",
    "files.save",
    "media.export",
    "audio.open",
    "audio.save",
    "web.readPage",
    "camera.capture",
  ]);

  function armCleanup(id, reply) {
    reply.started = performance.now();
    reply.timer = setTimeout(() => respond(id, "", "Action timed out.", "timeout"), reply.remaining);
  }

  async function reviewedRequest(fn, args) {
    if (++reviews === 1) {
      const now = performance.now();
      for (const reply of replies.values()) {
        clearTimeout(reply.timer);
        reply.remaining = Math.max(0, reply.remaining - (now - reply.started));
      }
    }
    try {
      return await fn(...args);
    } finally {
      if (--reviews === 0) {
        for (const [id, reply] of replies) armCleanup(id, reply);
      }
    }
  }

  function registerAction(name, handler) {
    if (typeof handler !== "function") throw failure("Expected an action handler.", "invalid_arguments");
    cove.actions.register(
      name,
      (input, reviewed) =>
        new Promise((resolve, reject) => {
          if (terminal) return reject(terminal);
          const id = nextId();
          const complete = (result, error, code) => respond(id, result, error, code);
          const reply = { resolve, reject, remaining: 180_000 };
          replies.set(id, reply);
          if (!reviews) armCleanup(id, reply);
          const fail = error => complete("", error?.message, error?.code || "callback_failed");
          try {
            Promise.resolve(
              withRun(undefined, handler, JSON.stringify([input, reviewed ?? null]), complete, id),
            ).catch(fail);
          } catch (error) {
            fail(error);
          }
        }),
    );
  }

  // WebAssembly listeners and invocations have independent identifiers. A single
  // listener can receive another action before the first response is ready.
  function subscribe(method, args) {
    if (method === "ui.offContextChange") {
      if (!subscriptions.has(args[0])) throw failure("Unknown context listener.", "invalid_arguments");
      return offContextChange(args[0]);
    }
    const id = method === "actions.register" ? args[1] : args[0];
    if (!receiveEvent || !Number.isInteger(id) || id <= 0)
      throw failure("Register a language listener first.", "invalid_arguments");
    if (method === "ui.onContextChange")
      return onContextChange(context => receiveEvent(id, 0, "[" + context + "]"), id);
    return registerAction(args[0], (json, _, invocation) => receiveEvent(id, invocation, json));
  }

  const events = new Set(["ui.onContextChange", "ui.offContextChange", "actions.register"]);
  function invoke(method, argsJSON) {
    const args = JSON.parse(argsJSON);
    if (!Array.isArray(args)) throw failure("Expected an array of SDK arguments.", "invalid_arguments");
    if (method === "supports") return Boolean(lookup(args[0]) && cove.supports(args[0]));
    if (method === "version" || method === "sdkVersion") return cove[method];
    if (method === "actions.thumbnailLimits") return cove.actions.thumbnailLimits;
    if (method === "ui.offContextChange") return subscribe(method, args);
    const fn = lookup(method);
    if (!fn) throw failure("Unknown or unsupported Cove SDK method.", "unsupported");
    if (events.has(method)) return subscribe(method, args);
    return request(method, fn, args);
  }

  async function request(method, fn, args) {
    const options = args[0];
    if (method === "audio.save" && options) options.bytes = bytes(options.bytes).buffer;
    if (method === "camera.capture" && options) {
      if (options.backdrop !== undefined)
        options.backdrop = new Uint8ClampedArray(bytes(options.backdrop).buffer);
      if (options.reference?.pixels !== undefined)
        options.reference.pixels = new Uint8ClampedArray(bytes(options.reference.pixels).buffer);
    }
    // A JSON null in an omitted optional slot must not become a camera option.
    if (options === null && /^(camera\.capture|images\.extractText|speech\.record|local\.)/.test(method))
      args[0] = undefined;
    if (method === "chat.updateReply" && args[1] === null) args[1] = undefined;
    if ((method === "sql.query" || method === "sql.execute") && args[1] === null) args[1] = [];
    const review = method.startsWith("images.") || method.startsWith("local.") || reviewMethods.has(method);
    const value = review ? await reviewedRequest(fn, args) : await fn(...args);
    if (method === "audio.open" && value) return { ...value, bytes: Array.from(new Uint8Array(value.bytes)) };
    // The SDK exposes equivalent id-based pick/extend/locate/close methods.
    if (method === "browser.requestSession" && value) return { id: value.id, domain: value.domain };
    return value;
  }

  function settle(run, value, error) {
    if (!run || run !== pending) return;
    pending = undefined;
    if (error) run.reject(error);
    else run.resolve(value);
  }

  function fatal(message) {
    terminal ??= failure(message || "Reopen this app to restart it.", "runtime_exited");
    failStartup(terminal);
    settle(pending, "", terminal);
    for (const id of replies.keys()) respond(id, "", terminal.message, terminal.code);
    for (const id of subscriptions.keys()) offContextChange(id);
  }

  function finish(resultJSON, errorText, code, runId) {
    if (runId !== undefined && runId !== pending?.id) return;
    const run = runId ? pending : callbackRun;
    if (!run && pending) throw failure("Use the run completion callback after awaiting.", "callback_failed");
    if (!run && (errorText || code)) failStartup(failure(errorText, code || "startup_failed"));
    else
      settle(
        run,
        resultJSON,
        (errorText || code) && failure(errorText, code || run?.errorCode || "request_failed"),
      );
  }

  // Only synchronous calls inherit a run. A listener can fire immediately
  // during registration, so clear the caller's scope for event delivery.
  function withRun(run, callback, ...args) {
    const previous = callbackRun;
    try {
      callbackRun = run;
      return callback(...args);
    } finally {
      callbackRun = previous;
    }
  }

  async function dispatch(run, callback, ...args) {
    try {
      await withRun(run, callback, ...args);
    } catch (error) {
      // With no captured run, only the caller awaiting this callback can
      // handle its failure. Never settle an unrelated active run.
      if (!run) throw error;
      settle(run, "", error || failure("App callback failed.", "callback_failed"));
    }
  }

  globalThis.CoveBridge = Object.freeze({
    ready,
    finish,
    fatal,
    registerAction,
    onContextChange,
    offContextChange,
    respond,
    onEvent(handler) {
      receiveEvent = handler;
    },
    onRun(handler) {
      if (typeof handler !== "function") throw new Error("Expected a run handler.");
      register(handler);
    },
    async run(input) {
      const handler = await ready;
      if (terminal) throw terminal;
      if (pending) throw failure("A run is already in progress.", "busy");
      return new Promise((resolve, reject) => {
        const run = (pending = { resolve, reject, id: nextId() });
        void dispatch(
          run,
          handler,
          input,
          (json, error, code) =>
            settle(run, json, (error || code) && failure(error, code || "request_failed")),
          run.id,
        );
      });
    },
    async call(method, argsJSON, done, discard, runId) {
      // Only an explicit ID identifies the originating run after an await.
      // Zero denotes page callbacks. Listener registration still belongs
      // to its caller, even though later events outlive that run.
      const id = runId ?? callbackRun?.id;
      const run = id && id === pending?.id ? pending : undefined;
      const stale = () => id && (!run || run !== pending);
      let json = "",
        message = "",
        code = "",
        applied = false;
      try {
        if (!stale()) await cove.ready;
        if (!stale()) {
          if (terminal) throw terminal;
          const result = invoke(method, argsJSON);
          // Subscription changes are synchronous. A different reply can end
          // this run at any await, so acknowledge each change in the same turn.
          applied = events.has(method);
          json = JSON.stringify((applied ? result : await result) ?? null);
        }
      } catch (error) {
        message = error?.message || "Cove request failed.";
        code =
          typeof error?.code === "string" && error.code
            ? error.code
            : error instanceof SyntaxError
              ? "invalid_arguments"
              : "request_failed";
      }
      if (!applied && stale()) {
        if (discard) await dispatch(run, discard);
        return;
      }
      if (run) run.errorCode = code;
      await dispatch(run, done, json, message, code);
    },
    async wasm(name) {
      if (name !== "app.wasm") throw new Error("Expected a packaged app.wasm module.");
      const { default: encoded } = await import(new URL("./app.wasm?cove-bytes", document.baseURI).href);
      return bytes(encoded);
    },
  });
})();
