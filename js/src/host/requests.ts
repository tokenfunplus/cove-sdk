import type { CoveBrowserSession } from "../contract.js";
import { requests, type Handler, type RpcName } from "../methods.js";
import { checkOptions } from "../request-options.js";
import type { Context } from "../state.js";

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
  phoneCamera: boolean;
};
type Response = { id: string; documentId?: string; value?: unknown; error?: string; code?: string };
export type Send = (message: { type: string; [key: string]: unknown }) => void;

export function createRequests(send: Send, documentId: string, phone: boolean, context: Context) {
  const pending = new Map<string, Pending>();

  function take(id: string) {
    const request = pending.get(id);
    if (request) {
      pending.delete(id);
      clearTimeout(request.timer);
    }
    return request;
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
    const ms = phone && pairedStorage ? 50_000 : timeout;
    return new Promise<Reply<N>>((resolve, reject) => {
      const timer = setTimeout(() => {
        take(id)?.reject(
          Object.assign(new Error("Request interrupted. Inspect saved data before retrying."), {
            code: "timeout",
          }),
        );
      }, ms);
      pending.set(id, {
        resolve: value => resolve(value as Reply<N>),
        reject,
        timer,
        bound,
        phoneCamera: phone && method === "camera.capture",
      });
      try {
        send({ type: "request", id, method, params, ...(bound && { documentId }) });
      } catch (error) {
        // A synchronous structured-clone failure must not consume a pending slot.
        take(id)?.reject(error);
      }
    });
  }

  function receive(data: Response) {
    if (pending.get(data.id)?.phoneCamera && data.documentId !== documentId) return;
    const request = take(data.id);
    if (!request) return;
    if (data.error) request.reject(Object.assign(new Error(data.error), { code: data.code }));
    else request.resolve(data.value);
  }

  function cancelDocument() {
    for (const [id, request] of pending) {
      if (request.bound)
        take(id)?.reject(
          Object.assign(new Error("App document closed; the host request was cancelled."), {
            code: "cancelled",
          }),
        );
    }
  }

  return { rpc, receive, cancelDocument };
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
