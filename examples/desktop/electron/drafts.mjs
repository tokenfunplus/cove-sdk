import { draft } from "../dist/client.mjs";

export function createDraftSession(app) {
  let active;
  let quitting = false;

  // Keep the main process alive until the in-flight grant has been revoked.
  app.on("before-quit", event => {
    if (!active) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    active.controller.abort();
    const deadline = setTimeout(() => app.exit(0), 5000);
    active.result.finally(() => {
      clearTimeout(deadline);
      app.quit();
    });
  });

  return async (code, prompt) => {
    if (quitting || active) return { error: "Wait for the current response." };
    const controller = new AbortController();
    active = { controller, result: draft(code, prompt, controller.signal) };
    try {
      return await active.result;
    } finally {
      active = undefined;
    }
  };
}
