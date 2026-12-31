import { extname } from "node:path";
import { CoveError } from "./desktop-error.js";
import { isRecord, send, type Route } from "./desktop-transport.js";

export { CoveError, type CoveErrorCode } from "./desktop-error.js";
export { CoveAppStorage, openDraft } from "./desktop-mac.js";

export interface LocalModel {
  id: string;
  name: string;
}

const capabilities = ["ocr", "transcribe", "image", "search"] as const;
export type DesktopCapability = (typeof capabilities)[number];

export interface DesktopTools {
  readonly capabilities: ReadonlySet<DesktopCapability>;
  /** A permitted tool can have no installed model. */
  modelsFor(capability: DesktopCapability): LocalModel[];
}

export interface DocumentMatch {
  text: string;
  score: number;
  page?: number;
}

export interface RequestOptions {
  signal?: AbortSignal;
}

export interface ModelOptions extends RequestOptions {
  modelID: string;
}

export interface FileOptions extends ModelOptions {
  /** Only the format extension is sent to Cove. */
  name: string;
}

export interface GenerationOptions extends ModelOptions {
  /** Replace the displayed text with this complete snapshot, including any model revisions. */
  onUpdate?: (answer: string) => void | Promise<void>;
}

export interface TranscriptionOptions extends FileOptions {
  language?: "" | "en" | "zh" | "ja";
}

export interface SearchOptions extends FileOptions {
  query: string;
}

function model(value: unknown): LocalModel {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !validText(value.id, 255) ||
    typeof value.name !== "string"
  )
    throw new CoveError("unavailable");
  return { id: value.id, name: value.name };
}

function modelID(id: string) {
  if (!validText(id, 255)) throw new CoveError("modelUnavailable");
  return id;
}

function validText(text: string, limit: number) {
  return (
    typeof text === "string" &&
    text.length <= limit * 2 &&
    !!text.trim() &&
    !text.includes("\0") &&
    [...text].length <= limit
  );
}

const extensions = {
  ocr: ["png", "jpeg", "jpg", "pdf"],
  transcribe: ["wav", "m4a", "mp3", "aac", "aiff", "caf", "flac"],
  search: ["txt", "md", "markdown", "pdf"],
};

function fileBody(tool: keyof typeof extensions, data: Uint8Array, options: FileOptions) {
  const ext = typeof options.name === "string" ? extname(options.name).slice(1).toLowerCase() : "";
  const limit = (tool === "transcribe" ? 16 : 4) << 20;
  if (!(data instanceof Uint8Array) || !data.length || data.length > limit || !extensions[tool].includes(ext))
    throw new CoveError("invalidFile");
  return {
    model_id: modelID(options.modelID),
    name: "input." + ext,
    data_base64: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64"),
  };
}

function textReply(reply: Record<string, unknown>) {
  if (typeof reply.text !== "string") throw new CoveError("processingFailed");
  return reply.text;
}

/** A single in-memory desktop connection to the local Cove service. */
export class Cove {
  #connection?: { port: number; token: string };
  readonly #lifetime = new AbortController();
  #revoking?: Promise<void>;

  private constructor(port: number, token: string) {
    this.#connection = { port, token };
  }

  async #request(
    route: Exclude<Route, "pair" | "confirm" | "connection">,
    signal?: AbortSignal,
    body?: Record<string, string>,
    onUpdate?: GenerationOptions["onUpdate"],
  ) {
    const lifetime = this.#lifetime.signal;
    if (!this.#connection || lifetime.aborted) throw new CoveError("disconnected");
    const stop = signal ? AbortSignal.any([signal, lifetime]) : lifetime;
    try {
      const result = await send(this.#connection, route, stop, body, onUpdate);
      if (lifetime.aborted) throw new CoveError("disconnected");
      return result;
    } catch (error) {
      if (lifetime.aborted) throw new CoveError("disconnected");
      if (error instanceof CoveError && error.code === "disconnected") {
        this.#connection = undefined;
        this.#lifetime.abort();
      }
      throw error;
    }
  }

  /** Redeem a single-use code from Settings > General > Desktop apps. */
  static async connect(pairingCode: string, { signal }: RequestOptions = {}): Promise<Cove> {
    const parts =
      typeof pairingCode === "string" &&
      /^cove1\.([1-9][0-9]{0,4})\.([A-Za-z0-9_-]{43})$/.exec(pairingCode.trim());
    if (!parts || Number(parts[1]) > 65535) throw new CoveError("invalidCode");
    const port = Number(parts[1]);
    // Finish a dispatched handshake even if the caller cancels. Its response
    // may contain the only credential that can release the reserved slot.
    let client: Cove | undefined;
    try {
      signal?.throwIfAborted();
      const { token, confirm } = await send({ port }, "pair", undefined, { code: parts[2]! });
      if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new CoveError("invalidCode");
      client = new Cove(port, token);
      signal?.throwIfAborted();
      if (confirm === true) {
        await send({ port, token }, "confirm");
        signal?.throwIfAborted();
      } else if (confirm !== undefined) {
        throw new CoveError("invalidCode");
      }
      return client;
    } catch (error) {
      if (!(error instanceof CoveError && error.code === "disconnected")) {
        try {
          await client?.disconnect();
        } catch {
          throw new CoveError("revocationUnconfirmed", true);
        }
      }
      if (signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
      if (client && error instanceof CoveError) throw new CoveError(error.code, true);
      throw error;
    }
  }

  async models({ signal }: RequestOptions = {}): Promise<LocalModel[]> {
    const { models } = await this.#request("models", signal);
    if (!Array.isArray(models)) throw new CoveError("unavailable");
    return models.map(model);
  }

  async tools({ signal }: RequestOptions = {}): Promise<DesktopTools> {
    const { capabilities: names, models } = await this.#request("tools", signal);
    if (
      !Array.isArray(names) ||
      !Array.isArray(models) ||
      !names.every(name => typeof name === "string") ||
      new Set(names).size !== names.length
    )
      throw new CoveError("unavailable");
    const granted = new Set(capabilities.filter(name => names.includes(name)));
    const inventory = models.map(item => {
      if (!isRecord(item) || typeof item.capability !== "string") throw new CoveError("unavailable");
      return { capability: item.capability, model: model(item) };
    });
    return {
      capabilities: granted,
      modelsFor: capability =>
        granted.has(capability)
          ? inventory.filter(item => item.capability === capability).map(item => item.model)
          : [],
    };
  }

  /** Abort the signal to cancel a queued or running request. Only a completed answer resolves. */
  async generateLocal(prompt: string, options: GenerationOptions): Promise<string> {
    if (!validText(prompt, 12000)) throw new CoveError("invalidPrompt");
    return textReply(
      await this.#request(
        "generate",
        options.signal,
        { prompt, model_id: modelID(options.modelID) },
        options.onUpdate,
      ),
    );
  }

  async recognizeText(data: Uint8Array, options: FileOptions): Promise<string> {
    return textReply(await this.#request("ocr", options.signal, fileBody("ocr", data, options)));
  }

  async transcribe(data: Uint8Array, options: TranscriptionOptions): Promise<string> {
    const language = options.language ?? "";
    if (!["", "en", "zh", "ja"].includes(language)) throw new CoveError("invalidFile");
    return textReply(
      await this.#request("transcribe", options.signal, {
        ...fileBody("transcribe", data, options),
        language,
      }),
    );
  }

  /** Return a PNG in memory. */
  async generateImage(prompt: string, options: ModelOptions): Promise<Uint8Array> {
    if (!validText(prompt, 1000)) throw new CoveError("invalidImagePrompt");
    const { png_base64 } = await this.#request("image", options.signal, {
      prompt,
      model_id: modelID(options.modelID),
    });
    if (typeof png_base64 !== "string") throw new CoveError("processingFailed");
    const data = Buffer.from(png_base64, "base64");
    if (
      data.length > 2 << 20 ||
      data.toString("base64") !== png_base64 ||
      !data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
    )
      throw new CoveError("processingFailed");
    return data;
  }

  /** Search only the document supplied for this request. */
  async searchDocument(data: Uint8Array, options: SearchOptions): Promise<DocumentMatch[]> {
    if (!validText(options.query, 400)) throw new CoveError("invalidQuery");
    const { matches } = await this.#request("search", options.signal, {
      ...fileBody("search", data, options),
      query: options.query,
    });
    if (!Array.isArray(matches) || matches.length > 5) throw new CoveError("processingFailed");
    return matches.map(item => {
      if (
        !isRecord(item) ||
        typeof item.text !== "string" ||
        typeof item.score !== "number" ||
        !Number.isFinite(item.score)
      )
        throw new CoveError("processingFailed");
      const match: DocumentMatch = { text: item.text, score: item.score };
      if (item.page !== undefined) {
        if (typeof item.page !== "number" || !Number.isSafeInteger(item.page) || item.page < 1)
          throw new CoveError("processingFailed");
        match.page = item.page;
      }
      return match;
    });
  }

  /** Revoke this grant and stop any in-flight local work. */
  async disconnect({ signal }: RequestOptions = {}): Promise<void> {
    if (!this.#connection) return;
    if (this.#revoking) return this.#revoking;
    if (signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
    this.#lifetime.abort();
    // A failed DELETE can be retried, but a closing client cannot start more work.
    this.#revoking = send(this.#connection, "connection", signal)
      .catch(error => {
        if (!(error instanceof CoveError && error.code === "disconnected")) throw error;
      })
      .then(() => {
        this.#connection = undefined;
      });
    try {
      await this.#revoking;
    } finally {
      this.#revoking = undefined;
    }
  }
}
