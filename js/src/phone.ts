import type { CoveSDK } from "./contract.js";

// The paired phone host can acknowledge these two calls with bare booleans.
// Keep object replies intact, including any additional fields from newer hosts.
export function phoneBindings(sdk: CoveSDK): CoveSDK {
  return Object.freeze({
    ...sdk,
    ui: Object.freeze<CoveSDK["ui"]>({
      ...sdk.ui,
      async toast(message) {
        const result: boolean | { ok: boolean } = await sdk.ui.toast(message);
        return typeof result === "boolean" ? { ok: result } : result;
      },
    }),
    speech: Object.freeze<CoveSDK["speech"]>({
      ...sdk.speech,
      async stop() {
        const result: boolean | { stopped: boolean } = await sdk.speech.stop();
        return typeof result === "boolean" ? { stopped: result } : result;
      },
    }),
  });
}
