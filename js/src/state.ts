import type { CoveContext, CoveSDK } from "./contract.js";

export type HostContext = CoveContext & { methods?: readonly string[] };
type Listener = (value: CoveContext) => void;

export function createContext(phone: boolean | "mock") {
  let current: HostContext = Object.freeze({ surface: "page", width: 0, height: 0 });
  const listeners = new Set<Listener>();

  function update(value: Partial<HostContext>) {
    current = Object.freeze({
      ...current,
      ...(value.speechPlayback && { speechError: undefined, speechVoice: undefined }),
      ...value,
    });
    for (const listener of listeners) {
      try {
        listener(current);
      } catch {
        // An App listener cannot block other listeners or protocol responses.
      }
    }
  }

  function onContextChange(listener: Listener) {
    if (typeof listener !== "function") throw new Error("Provide a host context listener");
    const alreadyRegistered = listeners.has(listener);
    listeners.add(listener);
    try {
      listener(current);
    } catch (error) {
      if (!alreadyRegistered) listeners.delete(listener);
      throw error;
    }
    return () => listeners.delete(listener);
  }

  function supports(method: string) {
    if (typeof method !== "string" || !current.methods?.includes(method)) return false;
    const paired = phone === "mock" ? current.phone === true : phone;
    if (paired && method === "media.remove") return false;
    if (paired && method === "media.put" && current.phoneCanEdit === false) return false;
    if (paired && method === "camera.capture") {
      return (
        current.surface === "page" &&
        current.phone === true &&
        current.connected === true &&
        current.camera === true
      );
    }
    if (method === "camera.capture" || method.startsWith("local.")) {
      return !paired && !current.phone && current.surface !== "inline";
    }
    return true;
  }

  return { update, supports, onContextChange, getContext: () => current };
}

export type Context = ReturnType<typeof createContext>;
type Action = Parameters<CoveSDK["actions"]["register"]>[1];

export function createActions(onChange: (names: string[]) => void) {
  const handlers = new Map<string, Action>();
  const announce = () => onChange([...handlers.keys()]);
  const actions: CoveSDK["actions"] = {
    thumbnailLimits: Object.freeze({
      maxBytes: 49152,
      maxSide: 768,
      totalURLBytes: 163840,
      maxPreviews: 2,
      maxPreviewBytes: 163840,
      maxPreviewSide: 2560,
      totalPreviewURLBytes: 917504,
      totalPixels: 25165824,
    }),
    register(name, handler) {
      if (typeof name !== "string" || typeof handler !== "function" || handlers.has(name)) {
        throw new Error("Register each action once with a function");
      }
      handlers.set(name, handler);
      announce();
    },
  };
  async function invoke(name: string, input: Record<string, unknown>) {
    const handler = handlers.get(name);
    if (!handler) throw new Error("This action is not registered. Wait for app startup or reopen it.");
    return handler(input);
  }
  return { actions: Object.freeze(actions), invoke, announce };
}
