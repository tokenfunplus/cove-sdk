import type { RpcName } from "./methods.js";
import type { Context } from "./state.js";

// Both the transport and the mock check options before calling a handler.
export function checkOptions(method: RpcName, options: unknown, { getContext, supports }: Context) {
  const context = getContext();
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
