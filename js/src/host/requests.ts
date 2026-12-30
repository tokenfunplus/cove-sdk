import type { CoveBrowserSession } from "../contract.js";
import { longRequestTimeout, requests, type Handler, type RpcName } from "../methods.js";
import { checkOptions } from "../request-options.js";
import type { Context, createActions } from "../state.js";

type Reply<N extends RpcName> = N extends "media.get"
  ? { mime: string; chunk: string; final: boolean } | null
  : N extends "sql.query"
    ? { rows?: Record<string, unknown>[] }
    : N extends "browser.requestSession"
      ? Pick<CoveBrowserSession, "id" | "domain"> | null
      : Handler<N> extends (...args: never[]) => Promise<infer R>
        ? R
        : never;

export type Rpc = <N extends RpcName>(method: N, params?: object) => Promise<Reply<N>>;
type Pending = {
  resolve(value: unknown): void;
  reject(reason: unknown): void;
  timer: ReturnType<typeof setTimeout>;
  bound: boolean;
  method: RpcName;
  requireDocument: boolean;
  nativeReplyBy?: number;
};
type Response = { id: string; documentId?: string; value?: unknown; error?: string; code?: string };
export type Send = (message: { type: string; [key: string]: unknown }) => void;

const elapsedNow = () => globalThis.performance?.now() ?? Date.now();
const saveTimeout = 600_000;

function interruptionError(method: RpcName, code: "timeout" | "cancelled") {
  // The browser might already have applied the action when a reply was lost.
  if (method === "browser.tabs.commit")
    return Object.assign(
      new Error(
        "The tab action's outcome is unknown. Refresh tabs in this copy and check for a pending return before retrying.",
      ),
      { code: "tab_commit_unknown" },
    );
  const message =
    code === "timeout"
      ? "Request interrupted. Inspect saved data before retrying."
      : "App document closed; the host request was cancelled.";
  return Object.assign(new Error(message), { code });
}

export function createRequests(
  send: Send,
  documentId: () => string,
  phone: boolean,
  context: Context,
  publish: ReturnType<typeof createActions>["publish"],
) {
  const pending = new Map<string, Pending>();

  function take(id: string) {
    const request = pending.get(id);
    if (request) {
      pending.delete(id);
      clearTimeout(request.timer);
    }
    return request;
  }

  function requestTimer(id: string, delay: number) {
    const timer = setTimeout(() => {
      const request = pending.get(id);
      if (!request || request.timer !== timer) return;
      take(id);
      request.reject(interruptionError(request.method, "timeout"));
    }, delay);
    return timer;
  }

  // A save may have started before the first host capability announcement.
  // Extend that request's deadline once, preserving its original start time.
  function upgradeSaveTimers() {
    for (const [id, request] of pending) {
      if (request.nativeReplyBy === undefined) continue;
      clearTimeout(request.timer);
      request.timer = requestTimer(id, Math.max(0, request.nativeReplyBy - elapsedNow()));
      delete request.nativeReplyBy;
    }
  }

  async function rpc<N extends RpcName>(method: N, params: object = {}): Promise<Reply<N>> {
    const error = unavailable(method, context);
    if (error) throw new Error(error);
    checkOptions(method, params, context);
    if (pending.size >= 32) throw new Error("Too many pending App requests.");
    const id = crypto.randomUUID();
    const { document: bound, timeout } = requests[method];
    const pairedStorage =
      method.startsWith("sql.") || (method.startsWith("media.") && method !== "media.export");
    if (method === "chat.updateReply") publish(id, params);
    const save = !phone && (method === "files.save" || method === "audio.save" || method === "media.export");
    const saveExpiresAt = save ? Date.now() + saveTimeout : undefined;
    const nativeSave = save && context.getContext().nativeFileDialogs === true;
    const ms = nativeSave ? longRequestTimeout : phone && pairedStorage ? 50_000 : timeout;
    return new Promise<Reply<N>>((resolve, reject) => {
      pending.set(id, {
        resolve: value => resolve(value as Reply<N>),
        reject,
        timer: requestTimer(id, ms),
        bound,
        method,
        requireDocument:
          (phone && method === "camera.capture") ||
          method.startsWith("audio.") ||
          method.startsWith("browser.tabs."),
        ...(save && !nativeSave && { nativeReplyBy: elapsedNow() + longRequestTimeout }),
      });
      try {
        send({
          type: "request",
          id,
          method,
          params,
          ...(bound && { documentId: documentId() }),
          ...(save && { saveExpiresAt }),
        });
      } catch (error) {
        // A synchronous structured-clone failure must not consume a pending slot.
        take(id)?.reject(error);
      }
    });
  }

  function receive(data: Response) {
    if (pending.get(data.id)?.requireDocument && data.documentId !== documentId()) return;
    const request = take(data.id);
    if (!request) return;
    if (data.error) request.reject(Object.assign(new Error(data.error), { code: data.code }));
    else request.resolve(data.value);
  }

  function cancelDocument() {
    for (const [id, request] of pending) {
      // These reviews omit document IDs on the wire but end with their initiating page.
      const review = request.method === "ai.generate" || request.method === "chat.addToDraft";
      if (request.bound || review) take(id)?.reject(interruptionError(request.method, "cancelled"));
    }
  }

  return { rpc, receive, cancelDocument, upgradeSaveTimers };
}

// Older hosts did not advertise every method. Only require explicit advertisement
// for the features that introduced that check in the original browser SDK.
function unavailable(method: RpcName, { supports }: Context) {
  if (supports(method)) return;
  if (method.startsWith("media.")) return "Open this Mini App in a compatible Cove workspace.";
  if (method.startsWith("browser.") || method === "ui.acceptBrowserTable") {
    return "Open a compatible Mini App in the Ask Cove side panel.";
  }
  if (method.startsWith("local.")) return "Open this App on a Mac with support for this local tool.";
  if (method.startsWith("images.")) return "Open this App in a Cove host with local image tools.";
  switch (method) {
    case "audio.open":
    case "audio.save":
      return "Open this installed App on a Mac with audio file support.";
    case "chat.updateReply":
      return "Open an authorized live reply in Chat.";
    case "ui.acceptBrowserSelection":
      return "No browser selection is awaiting acceptance.";
    case "ui.openChromeSetup":
      return "Open Chrome extension settings in Cove.";
    case "ai.generateLocal":
      return "Open this App in a Cove host with local-only text generation.";
    case "camera.capture":
      return "Open this App in a Cove host with camera capture.";
    case "health.receive":
      return "Open this App on a Mac with phone transfers.";
    case "web.readPage":
      return "Open this App in a Cove host with webpage reading.";
    case "speech.read":
    case "speech.transcribe":
      return "Open this App in a Cove host with managed speech.";
    case "speech.setAutoplay":
      return "Open this App in a Cove host with automatic reading.";
    case "speech.record":
    case "speech.stopRecording":
    case "speech.endCall":
      return "Open this App in a Cove host with microphone recording.";
  }
}
