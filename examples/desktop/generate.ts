import { Cove, CoveError } from "@tokenfunplus/cove-sdk/desktop";

// The Electron main process owns the one-shot connection.
export async function generate(
  code: string,
  prompt: string,
  warn: (message: string) => void = console.warn,
  signal?: AbortSignal,
) {
  if (typeof code !== "string" || code.length > 100) throw new CoveError("invalidCode");
  if (typeof prompt !== "string" || !prompt.trim() || prompt.includes("\0") || [...prompt].length > 12000) {
    throw new CoveError("invalidPrompt");
  }
  const client = await Cove.connect(code, { signal });
  try {
    const [model] = await client.models({ signal });
    if (!model) throw new CoveError("modelUnavailable");
    return await client.generateLocal(prompt, { modelID: model.id, signal });
  } catch (error) {
    if (error instanceof CoveError) throw new CoveError(error.code, true);
    throw error;
  } finally {
    try {
      await client.disconnect();
    } catch (error) {
      if (!(error instanceof CoveError && error.code === "disconnected")) {
        warn(
          "Could not confirm disconnection. Revoke access in Cove under Settings → General → Desktop apps.",
        );
      }
    }
  }
}

export async function draft(code: string, prompt: string, signal?: AbortSignal) {
  let warning: string | undefined;
  try {
    const text = await generate(
      code,
      prompt,
      message => {
        warning = message;
      },
      signal,
    );
    return { text, warning };
  } catch (error) {
    const message =
      error instanceof CoveError
        ? error.code === "modelUnavailable"
          ? "Install a text model in Cove → Settings → On this Mac, then pair with a new code."
          : error.message
        : "Could not generate a local draft.";
    return {
      error: warning ? `${message} ${warning}` : message,
      codeConsumed: error instanceof CoveError && error.codeConsumed,
      revocationUnconfirmed:
        !!warning || (error instanceof CoveError && error.code === "revocationUnconfirmed"),
    };
  }
}
