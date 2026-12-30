import type { RpcName } from "./methods.js";
import type { Context } from "./state.js";

// Both the transport and the mock check options before calling a handler.
export function checkOptions(method: RpcName, options: unknown, { getContext, supports }: Context) {
  const context = getContext();
  // Bound the copy before postMessage. The trusted host validates the WAV and filename.
  if (method === "audio.save") {
    const bytes = (options as { bytes?: unknown } | undefined)?.bytes;
    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength <= 44 || bytes.byteLength > 128 * 1024 * 1024)
      throw new Error("Provide a PCM WAV ArrayBuffer up to 128 MiB.");
  }
  if (
    method === "camera.capture" &&
    context.cameraReference !== true &&
    (options as { reference?: unknown } | undefined)?.reference !== undefined
  )
    throw new Error("This camera host does not support reference frames.");
  if (method === "camera.capture" && context.phone && options !== undefined) {
    const looks = context.cameraLooks === true;
    const keys = looks ? ["count", "look", "timerSeconds", "highResolution"] : ["count"];
    if (context.cameraReference === true) keys.push("reference");
    if (
      !options ||
      typeof options !== "object" ||
      Array.isArray(options) ||
      Object.keys(options).some(key => !keys.includes(key)) ||
      ("count" in options && options.count !== 1 && !(looks && options.count === 3))
    ) {
      throw new Error(
        looks
          ? "Use one or three photos and compatible phone options."
          : "The phone camera supports one photo per request. Use {count: 1}.",
      );
    }
  }
  if (context.phone && context.connected === false) {
    throw new Error("Connection interrupted. Wait for Wi-Fi and try again.");
  }
  if (!options || typeof options !== "object") return;
  if (
    (method === "ai.generate" || method === "speech.read") &&
    "role" in options &&
    options.role !== undefined &&
    (typeof options.role !== "string" || !context.modelRoles?.includes(options.role))
  ) {
    throw new Error("Unknown model role. Review the roles in App settings.");
  }
  if (
    (method === "speech.speak" || method === "speech.read") &&
    "autoplay" in options &&
    options.autoplay === true &&
    !supports("speech.setAutoplay")
  ) {
    throw new Error("Open this App in a Cove host with automatic reading.");
  }
}
