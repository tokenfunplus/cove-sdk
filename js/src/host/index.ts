import type { CoveSDK } from "../contract.js";
import { api } from "../methods.js";
import { createModules } from "../modules/index.js";
import { phoneBindings } from "../phone.js";
import { createActions, createContext, hasTabContext, type HostContext } from "../state.js";
import { createRequests, type Send } from "./requests.js";

type Incoming =
  | { type: "host-context"; value: Partial<HostContext>; documentId?: string }
  | { type: "theme"; value: string; tokens?: Record<string, unknown> }
  | {
      type: "invoke";
      id: string;
      name: string;
      documentId?: string;
      selectionId?: string;
      input: Record<string, unknown>;
    }
  | { type: "response"; id: string; documentId?: string; value?: unknown; error?: string; code?: string };

const namespace = "cove-spike";
let documentId = crypto.randomUUID();
let pageHidden = false;
const candidate = (window as Window & { covePhonePort?: MessagePort }).covePhonePort;
const port = typeof MessagePort !== "undefined" && candidate instanceof MessagePort ? candidate : null;
const send: Send = data => {
  const message = { namespace, ...data };
  if (port) port.postMessage(message);
  else parent.postMessage(message, "*");
};

const context = createContext(!!port);
const actions = createActions(names => send({ type: "registered", names }));
const requests = createRequests(send, () => documentId, !!port, context, actions.publish);
const announce = () => send({ type: "sdk-ready", documentId });

let contextReceived = false;
let themeReceived = false;
let resolveReady: () => void;
let rejectReady: (reason: Error) => void;
const ready = new Promise<void>((resolve, reject) => {
  resolveReady = resolve;
  rejectReady = reject;
});
// Legacy Apps may never consume this promise.
ready.catch(() => {});

function finishReady() {
  if (contextReceived && themeReceived) {
    clearInterval(greeting);
    resolveReady();
  }
}

const documentFields = ["browserTable", "browserSession", "browserSelection", "suggestedText", "handoff"];
async function receive(event: MessageEvent<Incoming & { namespace: string }>) {
  const data = event.data;
  if ((!port && event.source !== parent) || !data || data.namespace !== namespace) return;
  switch (data.type) {
    case "host-context": {
      if (!data.value || typeof data.value !== "object") return;
      const tabContext = hasTabContext(data.value);
      if (pageHidden && tabContext) return;
      const scoped =
        tabContext ||
        data.documentId !== undefined ||
        (port && (data.value.camera === true || data.value.cameraLooks === true)) ||
        documentFields.some(key => Object.hasOwn(data.value, key));
      if (scoped && data.documentId !== documentId) return;
      if (!port && data.value.nativeFileDialogs === true && !context.getContext().nativeFileDialogs)
        requests.upgradeSaveTimers();
      contextReceived = true;
      finishReady();
      document.documentElement.dataset.coveSurface = data.value.surface ?? context.getContext().surface;
      context.update(data.value);
      break;
    }
    case "theme":
      document.documentElement.dataset.coveTheme = data.value;
      for (const [name, value] of Object.entries(data.tokens ?? {})) {
        if (name.startsWith("--cove-") && typeof value === "string") {
          document.documentElement.style.setProperty(name, value);
        }
      }
      themeReceived = true;
      finishReady();
      actions.announce();
      break;
    case "invoke":
      try {
        if (data.selectionId !== undefined && data.documentId !== documentId)
          throw new Error("The selection changed. Review it again in Chat.");
        const value = await actions.invoke(data.name, data.input, data.selectionId);
        send({ type: "action-result", id: data.id, value });
      } catch (error) {
        send({
          type: "action-result",
          id: data.id,
          error: error instanceof Error ? error.message : "App action failed",
        });
      }
      break;
    case "response":
      if (typeof data.id !== "string" || (data.documentId !== undefined && data.documentId !== documentId))
        return;
      requests.receive(data);
  }
}

if (port) port.onmessage = receive;
else addEventListener("message", receive);
addEventListener("pagehide", event => {
  // A cached phone document retains its private port and pending reviews.
  if (port && event.persisted) return;
  pageHidden = true;
  context.clearTabs();
  actions.clearSelection();
  send({ type: "sdk-pagehide", documentId });
  requests.cancelDocument();
});
addEventListener("pageshow", event => {
  if (!event.persisted) return;
  // Reject stale tab capabilities queued by the previous desktop document.
  if (!port) documentId = crypto.randomUUID();
  pageHidden = false;
  announce();
});

// Only fixed categories may leave the document, never URLs or exception details.
addEventListener(
  "error",
  event => {
    send({
      type: "sdk-error",
      kind: event.target && event.target !== window ? "resource_error" : "script_error",
    });
  },
  true,
);
addEventListener("unhandledrejection", () => send({ type: "sdk-error", kind: "promise_rejection" }));

const sdk: CoveSDK = {
  version: "__COVE_HOST_VERSION__",
  ...api,
  ready,
  supports: context.supports,
  ...createModules(requests.rpc, context, !!port),
  actions: actions.actions,
};
Object.defineProperty(window, "cove", {
  value: port ? phoneBindings(sdk) : Object.freeze(sdk),
  writable: false,
});

let attempts = 0;
function greet() {
  if (pageHidden || (contextReceived && themeReceived)) return;
  if (++attempts > 40) {
    clearInterval(greeting);
    rejectReady(new Error("Cove did not initialize this App. Reopen it in a compatible Cove build."));
    return;
  }
  announce();
}
const greeting = setInterval(greet, 250);
greet();
