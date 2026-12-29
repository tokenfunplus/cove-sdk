// The language bindings share the host SDK's permission and review lifecycle.
(() => {
  "use strict";
  let register, failStartup, pending, callbackRun, terminal;
  const registered = new Promise((resolve, reject) => {
    register = resolve;
    failStartup = reject;
  });
  const ready = Promise.all([cove.ready, registered]).then(([, handler]) => handler);

  function failure(message, code) {
    return Object.assign(new Error(message), { code });
  }

  // Callbacks, live sessions and binary audio need a page adapter. Serializing
  // an ArrayBuffer as JSON would silently drop the entire audio payload.
  const needsAdapter = new Set([
    "actions.register",
    "ui.onContextChange",
    "browser.requestSession",
    "audio.open",
    "audio.save",
  ]);
  function lookup(method) {
    if (typeof method !== "string" || needsAdapter.has(method)) return;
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

  async function invoke(method, argsJSON) {
    await cove.ready;
    const args = JSON.parse(argsJSON);
    if (!Array.isArray(args)) throw failure("Expected an array of SDK arguments.", "invalid_arguments");
    if (method === "supports") return Boolean(lookup(args[0]) && cove.supports(args[0]));
    const fn = lookup(method);
    if (!fn) throw failure("Unknown or unsupported Cove SDK method.", "unsupported");
    return fn(...args);
  }

  // Object identity is a per-run token. Never settle a newer request from a
  // delayed callback, including a rejection after a previous run completed.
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
  }

  function finish(resultJSON, errorText, code) {
    const run = callbackRun;
    // Outside synchronous dispatch there is no reliable way to identify the
    // caller. An async handler must use the closure supplied by onRun.
    if (!run && pending) throw failure("Use the run completion callback after awaiting.", "callback_failed");
    if (!run && errorText) failStartup(failure(errorText, code || "startup_failed"));
    else
      settle(
        run,
        resultJSON,
        errorText && failure(errorText, code || callbackRun?.errorCode || "request_failed"),
      );
  }

  async function dispatch(run, callback, ...args) {
    const previous = callbackRun;
    let result;
    try {
      try {
        callbackRun = run;
        result = callback(...args);
      } finally {
        callbackRun = previous;
      }
      await result;
    } catch (error) {
      settle(run, "", error || failure("App callback failed.", "callback_failed"));
    }
  }

  globalThis.CoveBridge = Object.freeze({
    ready,
    finish,
    fatal,
    onRun(handler) {
      if (typeof handler !== "function") throw new Error("Expected a run handler.");
      register(handler);
    },
    async run(input) {
      const handler = await ready;
      if (terminal) throw terminal;
      if (pending) throw failure("A run is already in progress.", "busy");
      return new Promise((resolve, reject) => {
        const run = (pending = { resolve, reject });
        // Carry the run identity across awaits in custom JS and async bindings.
        void dispatch(run, handler, input, (json, error, code) =>
          settle(run, json, error && failure(error, code || "request_failed")),
        );
      });
    },
    async call(method, argsJSON, done, discard) {
      const run = callbackRun;
      let json = "",
        message = "",
        code = "";
      try {
        if (terminal) throw terminal;
        json = JSON.stringify((await invoke(method, argsJSON)) ?? null);
      } catch (error) {
        message = error?.message || "Cove request failed.";
        code = error?.code || (error instanceof SyntaxError ? "invalid_arguments" : "request_failed");
      }
      if (run && run !== pending) {
        // Native bindings hold the callback until either delivery or discard.
        // A stale reply must release it without running application code.
        if (discard) await dispatch(run, discard);
        return;
      }
      if (run) run.errorCode = code;
      await dispatch(run, done, json, message, code);
    },
    async wasm(name) {
      if (name !== "app.wasm") throw new Error("Expected a packaged app.wasm module.");
      const { default: encoded } = await import(new URL("./app.wasm?cove-bytes", document.baseURI).href);
      const binary = atob(encoded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
      return bytes;
    },
  });
})();
