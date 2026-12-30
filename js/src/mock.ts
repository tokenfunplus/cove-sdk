import type { CoveContext, CoveSDK } from "./contract.js";
import { api, requests, type Handler, type RpcName } from "./methods.js";
import { checkOptions } from "./request-options.js";
import { createActions, createContext } from "./state.js";

/** Use the same arguments and resolved values as Mini App calls, without RPC envelopes. */
export type MockHandlers = {
  [N in RpcName]?: Handler<N> extends (...args: infer A) => Promise<infer R>
    ? (...args: A) => R | Promise<R>
    : never;
};

export interface MockOptions {
  context?: Partial<CoveContext>;
  handlers?: MockHandlers;
  version?: string;
}

export interface MockCove extends CoveSDK {
  readonly mock: {
    setContext(patch: Partial<CoveContext>): void;
    invoke(
      name: string,
      input?: Record<string, unknown>,
      /** Use the latest chat.updateReply result to simulate a reviewed chat.edit. */
      selectionId?: string,
    ): ReturnType<Parameters<CoveSDK["actions"]["register"]>[1]>;
  };
}

// Phone grants may expose a subset of these methods. Supplying a handler
// simulates a grant, but cannot add desktop-only features to a phone view.
const phoneMethods = new Set<RpcName>([
  "camera.capture",
  "media.usage",
  "media.get",
  "media.put",
  "media.export",
  "sql.query",
  "sql.execute",
  "sql.transaction",
  "sql.migrate",
  "sql.dataVersion",
  "ui.confirm",
  "ui.toast",
  "health.receive",
  "chat.addToDraft",
  "ai.generate",
  "ai.generateLocal",
  "ai.cancel",
  "images.recognize",
  "images.extractText",
  "speech.transcribe",
  "speech.read",
  "speech.stop",
  "speech.setAutoplay",
]);

/** Create an isolated SDK. No network, native dialogs, storage or global installation. */
export function createMockCove(options: MockOptions = {}): MockCove {
  const handlers = { ...options.handlers };
  const actions = createActions(() => {});
  const context = createContext("mock");
  const tabs: Record<string, unknown> = {};
  const groups: Record<string, Record<string, unknown>> = {
    browser: { tabs },
    media: { supportsExport: context.supportsExport },
    ui: { getContext: context.getContext, onContextChange: context.onContextChange },
  };
  const names = Object.keys(requests) as RpcName[];
  let revision = 0;
  let mediaExportFormats: CoveContext["mediaExportFormats"];

  function setContext(patch: Partial<CoveContext>) {
    const next = { ...context.getContext(), ...patch };
    const { surface, phone } = next;
    const methods: string[] = ["ui.getContext", "ui.onContextChange"];
    if (!phone && surface !== "inline") methods.push("actions.register");
    for (const name of names) {
      if (typeof handlers[name] !== "function") continue;
      if (phone && !phoneMethods.has(name)) continue;
      if (phone && name === "media.put" && next.phoneCanEdit !== true) continue;
      if (name === "ui.openChromeSetup" && surface !== "page") continue;
      if (name === "chat.updateReply" && (surface !== "panel" || next.suggestedText?.placement !== "chat"))
        continue;
      const inline = name === "ui.setInlineHeight" || name === "ui.openPanelWithDraft";
      if (name === "ui.openPanel" || inline === (surface === "inline")) methods.push(name);
    }
    if (!methods.includes("chat.updateReply")) {
      revision++;
      actions.clearSelection();
    }
    // Read-only views hide export formats without changing the mock host's configuration.
    if (Object.hasOwn(patch, "mediaExportFormats")) {
      mediaExportFormats = Array.isArray(patch.mediaExportFormats)
        ? [...patch.mediaExportFormats]
        : undefined;
    }
    context.update({ ...patch, mediaExportFormats, methods });
  }
  setContext(options.context ?? {});

  const updateReply = handlers["chat.updateReply"];
  if (updateReply) {
    // A delayed acknowledgement cannot replace a newer publication.
    handlers["chat.updateReply"] = async (...args) => {
      const current = ++revision;
      actions.clearSelection();
      const [text, label, options] = args;
      const publication = { text, label, editable: options?.editable };
      const result = await updateReply(...args);
      if (current === revision) actions.publish(result.selectionId, publication);
      return result;
    };
  }

  for (const name of names) {
    const [group, method, nested] = name.split(".") as [string, string, string?];
    const members = nested ? tabs : (groups[group] ??= {});
    members[nested ?? method] = async (...args: unknown[]) => {
      const handler = handlers[name] as ((...args: unknown[]) => unknown) | undefined;
      if (!handler || !context.supports(name)) {
        throw new Error(`Mock method ${name} is unavailable. Check the current surface and mock handlers.`);
      }
      checkOptions(name, name === "ai.generate" ? args[1] : args[0], context);
      if (name === "images.extractText" && !context.getContext().phone) return handler();
      return handler(...args);
    };
  }
  Object.freeze(tabs);
  for (const members of Object.values(groups)) Object.freeze(members);

  // The exhaustive requests table supplies all the asynchronous method groups.
  return Object.freeze({
    ...groups,
    ...api,
    version: options.version ?? "mock",
    ready: Promise.resolve(),
    supports: context.supports,
    actions: actions.actions,
    mock: Object.freeze({
      setContext,
      async invoke(name: string, input = {}, selectionId?: string) {
        if (!context.supports("actions.register")) {
          throw new Error("Mock actions are unavailable in phone and inline views.");
        }
        return actions.invoke(name, input, selectionId);
      },
    }),
  }) as MockCove;
}
