// This adapter is shared by the Rust and Embedded Swift bindings.
(async () => {
  "use strict";
  const bridge = globalThis.CoveBridge;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });
  let app,
    activeRun = 0;
  const view = (ptr, length) => new Uint8Array(app.memory.buffer, ptr >>> 0, length);
  const read = (ptr, length) => decoder.decode(view(ptr, length));

  // The guest consumes and frees each input. Allocation can grow memory and
  // invalidate earlier views, so always acquire the view after allocating.
  function deliver(runId, entry, text, ...args) {
    const previous = activeRun;
    try {
      activeRun = runId;
      const bytes = encoder.encode(text);
      const ptr = app.cove_alloc(bytes.length);
      view(ptr, bytes.length).set(bytes);
      entry(ptr, bytes.length, ...args);
    } catch (error) {
      // A trap may leave the module's stack and pending callbacks unusable.
      bridge.fatal(error.message || "The WebAssembly app failed.");
    } finally {
      activeRun = previous;
    }
  }

  function reply(ptr, length, ok, codeLength) {
    if (ok) return [read(ptr, length), "", ""];
    const message = read(ptr + codeLength, length - codeLength);
    return ["", message || "App request failed.", codeLength ? read(ptr, codeLength) : ""];
  }

  const { instance } = await WebAssembly.instantiate(await bridge.wasm("app.wasm"), {
    cove: {
      call(method, methodLength, args, argsLength, id, runId = activeRun) {
        bridge.call(
          read(method, methodLength),
          read(args, argsLength),
          (result, error, code = "") => {
            // A single guest allocation carries both the code and the message.
            const prefix = error ? code : "";
            deliver(
              runId,
              app.cove_done,
              prefix + (error || result),
              id,
              error ? 0 : 1,
              prefix ? encoder.encode(prefix).length : 0,
            );
          },
          () => deliver(runId, app.cove_done, "", id, -1, 0),
          runId,
        );
      },
      finish(ptr, length, ok, codeLength = 0, runId = activeRun) {
        bridge.finish(...reply(ptr, length, ok, codeLength), runId);
      },
      respond(invocationId, ptr, length, ok, codeLength) {
        bridge.respond(invocationId, ...reply(ptr, length, ok, codeLength));
      },
    },
    // Embedded Swift uses random_get for standard library initialization.
    wasi_snapshot_preview1: {
      // Swift's cooperative executor links libc diagnostics. No file descriptors
      // are exposed to the guest. WASI errno 8 is BADF.
      fd_close: () => 8,
      fd_fdstat_get: () => 8,
      fd_seek: () => 8,
      fd_write: () => 8,
      random_get(ptr, length) {
        const bytes = view(ptr, length);
        for (let i = 0; i < bytes.length; i += 65536) {
          crypto.getRandomValues(bytes.subarray(i, i + 65536));
        }
        return 0;
      },
    },
  });
  app = instance.exports;
  app._initialize?.();
  bridge.onEvent((listenerId, invocationId, json) =>
    deliver(0, app.cove_event, json, listenerId, invocationId),
  );
  bridge.onRun((input, _, runId) => deliver(runId, app.cove_run, input, runId));
})().catch(error => globalThis.CoveBridge.fatal(error.message || "The WebAssembly app failed."));
