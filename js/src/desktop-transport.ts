import { request, type IncomingMessage } from "node:http";
import { CoveError, type CoveErrorCode } from "./desktop-error.js";

export type Route =
  | "pair"
  | "confirm"
  | "models"
  | "tools"
  | "generate"
  | "ocr"
  | "transcribe"
  | "image"
  | "search"
  | "connection";
type Reply = Record<string, unknown>;
type Update = (answer: string) => void | Promise<void>;

function failure(route: Route, status: number): CoveErrorCode {
  if (route === "confirm" && status !== 401) return "unavailable";
  switch (status) {
    case 400:
    case 413:
      if (route === "pair") return "invalidCode";
      if (route === "generate") return "invalidPrompt";
      if (route === "image") return "invalidImagePrompt";
      return "invalidFile";
    case 401:
      return route === "pair" ? "invalidCode" : "disconnected";
    case 403:
      return "permissionDenied";
    case 409:
      return "busy";
    case 422:
      return "modelUnavailable";
    case 502:
      return "processingFailed";
    default:
      return "unavailable";
  }
}

export function isRecord(value: unknown): value is Reply {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function readJSON(response: IncomingMessage, limit: number): Promise<Reply> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > limit) throw new CoveError("unavailable");
    chunks.push(chunk);
  }
  const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  if (!isRecord(value)) throw new CoveError("unavailable");
  return value;
}

// Decode complete NDJSON records. UTF-8 sequences and newlines can cross any TCP chunk boundary.
async function* lines(response: IncomingMessage) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let tail = "";
  let size = 0;
  let recordBytes = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > 8 << 20) throw new CoveError("incomplete");
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(0x0a, start);
      const part = chunk.subarray(start, end < 0 ? chunk.length : end);
      recordBytes += part.length;
      if (recordBytes > 1 << 20) throw new CoveError("incomplete");
      tail += decoder.decode(part, { stream: end < 0 });
      if (end < 0) break;
      yield tail;
      tail = "";
      recordBytes = 0;
      start = end + 1;
    }
  }
  tail += decoder.decode();
  if (tail) yield tail;
}

async function stream(response: IncomingMessage, signal: AbortSignal, onUpdate?: Update) {
  let answer = "";
  let size = 0;
  let complete = false;
  for await (const line of lines(response)) {
    signal.throwIfAborted();
    if (complete) throw new CoveError("incomplete");
    const event: unknown = JSON.parse(line);
    if (!isRecord(event)) throw new CoveError("incomplete");
    if (event.type === "error" && event.code === "disconnected") throw new CoveError("disconnected");
    if (event.type === "done" && answer.trim()) {
      // HTTP framing can still fail after a newline-terminated done record.
      if (!response.headers["content-length"] && !response.headers["transfer-encoding"]) return answer;
      complete = true;
      continue;
    }
    if (
      event.type !== "delta" ||
      typeof event.text !== "string" ||
      /\p{Surrogate}/u.test(event.text) ||
      (event.reset !== undefined && typeof event.reset !== "boolean")
    ) {
      throw new CoveError("incomplete");
    }
    if (event.reset) {
      answer = "";
      size = 0;
    }
    size += Buffer.byteLength(event.text);
    if (size > 128 << 10) throw new CoveError("incomplete");
    answer += event.text;
    await onUpdate?.(answer);
  }
  if (complete && response.complete) return answer;
  throw new CoveError("incomplete");
}

// The HTTP signal closes the socket. Also stop waiting if a consumer has paused in onUpdate.
function abortableStream(response: IncomingMessage, signal: AbortSignal, onUpdate?: Update) {
  return new Promise<string>((resolve, reject) => {
    const cancel = () => reject(new CoveError("incomplete"));
    if (signal.aborted) return cancel();
    signal.addEventListener("abort", cancel, { once: true });
    stream(response, signal, onUpdate)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", cancel));
  });
}

export async function send(
  connection: { port: number; token?: string },
  route: Route,
  signal?: AbortSignal,
  body?: Record<string, string>,
  onUpdate?: Update,
): Promise<Reply> {
  const control = route === "pair" || route === "confirm" || route === "connection";
  const timeout = AbortSignal.timeout(control ? 2_000 : body ? 600_000 : 60_000);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: IncomingMessage | undefined;
  try {
    stop.throwIfAborted();
    const payload = body ? JSON.stringify(body) : "";
    // Large uploads can mask early 401/403/409 replies behind a socket write error.
    const expect = (body?.data_base64?.length ?? 0) > 128 << 10;
    // Bypass the global HTTP agent, proxy settings, browser cookies and redirect handling.
    response = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = request(
        {
          agent: false,
          hostname: "127.0.0.1",
          port: connection.port,
          method: route === "connection" ? "DELETE" : body || route === "confirm" ? "POST" : "GET",
          path: "/api/desktop/v1/" + route,
          signal: stop,
          headers: {
            Host: "127.0.0.1:" + connection.port,
            "X-Cove-Desktop": "1",
            ...(route === "pair" && { "X-Cove-Pair-Confirmation": "1" }),
            ...(expect && { Expect: "100-continue", "Content-Length": Buffer.byteLength(payload) }),
            ...(body && { "Content-Type": "application/json" }),
            ...(connection.token && { Authorization: "Bearer " + connection.token }),
          },
        },
        resolve,
      );
      req.once("error", reject);
      req.once("upgrade", (_, socket) => {
        socket.destroy();
        reject(new CoveError("unavailable"));
      });
      if (!expect) {
        req.end(payload);
        return;
      }
      // Some older HTTP servers ignore Expect. Send at most once, and only
      // if the server has not already issued a final response.
      const upload = () => {
        clearTimeout(fallback);
        if (!req.destroyed && !req.writableEnded) req.end(payload);
      };
      const fallback = setTimeout(upload, 500);
      req.once("continue", upload);
      req.once("response", () => clearTimeout(fallback));
      req.once("close", () => clearTimeout(fallback));
      req.flushHeaders();
    });
    const status = response.statusCode ?? 0;
    // Older desktop services expose only chat models.
    if (route === "tools" && status === 404) return { capabilities: [], models: [] };
    const expected = route === "pair" ? 201 : control ? 204 : 200;
    if (status !== expected) throw new CoveError(failure(route, status));
    if (expected === 204) return {};
    const type = response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
    if (route === "generate") {
      if (type !== "application/x-ndjson") throw new CoveError("incomplete");
      return { text: await abortableStream(response, stop, onUpdate) };
    }
    if (type !== "application/json") throw new CoveError("unavailable");
    return await readJSON(response, route === "pair" ? 1024 : 4 << 20);
  } catch (error) {
    if (signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
    if (error instanceof CoveError) throw error;
    // Parsing and transport errors can contain the original bytes or authorization headers.
    throw new CoveError(route === "generate" && response ? "incomplete" : "unavailable");
  } finally {
    response?.destroy();
  }
}
