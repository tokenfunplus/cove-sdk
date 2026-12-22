import type { CoveSDK } from "./contract.js";
import { phoneBindings } from "./phone.js";

export type * from "./contract.js";

const phoneHosts = new WeakMap<CoveSDK, CoveSDK>();

function currentHost() {
  if (typeof window === "undefined") return;
  const { cove: sdk, covePhonePort } = window as Window & { cove?: CoveSDK; covePhonePort?: MessagePort };
  // The phone port exists before ready, even on hosts with an older SDK.
  if (!sdk || !covePhonePort) return sdk;
  let bindings = phoneHosts.get(sdk);
  if (!bindings) {
    bindings = phoneBindings(sdk);
    phoneHosts.set(sdk, bindings);
  }
  return bindings;
}

/** Return the current document's SDK. The host must supply /cove-sdk.js first. */
export function getCove(): CoveSDK {
  const sdk = currentHost();
  if (!sdk) {
    throw new Error(
      "Load /cove-sdk.js in Cove before using the SDK, or inject createMockCove() in development.",
    );
  }
  return sdk;
}

/** Defer access for SSR and early imports. Never start another host connection. */
export const cove: CoveSDK =
  currentHost() ??
  new Proxy({} as CoveSDK, {
    get: (_, key) => Reflect.get(getCove(), key),
    has: (_, key) => Reflect.has(getCove(), key),
    ownKeys: () => Reflect.ownKeys(getCove()),
    getOwnPropertyDescriptor: (_, key) => {
      const descriptor = Reflect.getOwnPropertyDescriptor(getCove(), key);
      return descriptor && { ...descriptor, configurable: true };
    },
    set: () => false,
    defineProperty: () => false,
    deleteProperty: () => false,
    preventExtensions: () => false,
  });
