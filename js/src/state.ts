import type { CoveContext, CoveSDK } from "./contract.js";

export type HostContext = CoveContext & { methods?: readonly string[] };
const isTabMethod = (name: string) => typeof name === "string" && name.startsWith("browser.tabs.");

export function hasTabContext(value: Partial<HostContext>) {
  return (
    Object.hasOwn(value, "endedTabReturn") ||
    (Array.isArray(value.methods) && value.methods.some(isTabMethod))
  );
}

type Listener = (value: CoveContext) => void;

export function createContext(phone: boolean | "mock") {
  let current: HostContext = Object.freeze({ surface: "page", width: 0, height: 0 });
  const listeners = new Set<Listener>();

  function update(value: Partial<HostContext>) {
    const next = {
      ...current,
      ...(value.speechPlayback && { speechError: undefined, speechVoice: undefined }),
      ...value,
    };
    // A complete method announcement replaces format support. Unrelated
    // updates such as playback changes leave the approved formats intact.
    if (Object.hasOwn(value, "methods") || Object.hasOwn(value, "mediaExportFormats")) {
      const formats = value.mediaExportFormats;
      if (
        Array.isArray(next.methods) &&
        next.methods.includes("media.export") &&
        Array.isArray(formats) &&
        formats.every(type => typeof type === "string")
      ) {
        next.mediaExportFormats = Object.freeze([...formats]);
      } else delete next.mediaExportFormats;
    }
    current = Object.freeze(next);
    for (const listener of listeners) {
      try {
        listener(current);
      } catch {
        // An App listener cannot block other listeners or protocol responses.
      }
    }
  }

  function clearTabs() {
    if (!hasTabContext(current)) return;
    const { endedTabReturn, ...next } = current;
    if (Array.isArray(next.methods)) next.methods = next.methods.filter(name => !isTabMethod(name));
    current = Object.freeze(next);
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
    if (method === "media.supportsExport") return current.mediaExportFormats !== undefined;
    if (typeof method !== "string" || !Array.isArray(current.methods) || !current.methods.includes(method))
      return false;
    const paired = phone === "mock" ? current.phone === true : phone;
    if (method.startsWith("audio.")) {
      return (
        !paired &&
        !current.phone &&
        !current.readOnly &&
        (current.surface === "page" || current.surface === "panel")
      );
    }
    if (isTabMethod(method)) {
      return !paired && !current.phone && !current.readOnly && current.surface === "panel";
    }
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

  function supportsExport(mimeType: string) {
    return (
      typeof mimeType === "string" &&
      supports("media.export") &&
      (!(phone === true || current.phone) || current.connected === true) &&
      current.mediaExportFormats?.includes(mimeType.toLowerCase()) === true
    );
  }

  return { update, clearTabs, supports, supportsExport, onContextChange, getContext: () => current };
}

export type Context = ReturnType<typeof createContext>;
type Action = Parameters<CoveSDK["actions"]["register"]>[1];

type Selection = Parameters<Action>[1];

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
  // Invalidate the prior selection as soon as a new publication starts,
  // even when the user publishes the same text twice.
  let latest: Selection;
  function clearSelection() {
    latest = undefined;
  }

  function publish(id: string, options: { text?: string; label?: string; editable?: boolean }) {
    const text = typeof options.text === "string" ? options.text.trim() : "";
    const label = typeof options.label === "string" ? options.label.trim() : "";
    latest =
      options.editable === false
        ? undefined
        : Object.freeze({
            id,
            text,
            label:
              label && text.includes(label) && new TextEncoder().encode(label).length <= 480
                ? label
                : undefined,
          });
  }

  async function invoke(name: string, input: Record<string, unknown>, selectionId?: string) {
    const handler = handlers.get(name);
    if (!handler) throw new Error("This action is not registered. Wait for app startup or reopen it.");
    if (selectionId === undefined) return handler(input);
    if (name !== "chat.edit" || !latest || latest.id !== selectionId)
      throw new Error("The selection changed. Review it again in Chat.");
    const reviewed = latest;
    clearSelection();
    return handler(input, reviewed);
  }
  return { actions: Object.freeze(actions), invoke, announce, publish, clearSelection };
}
