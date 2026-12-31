const messages = {
  invalidCode: "Create a new desktop code in Cove and supply the entire code.",
  disconnected: "Access expired or was revoked. Pair with Cove again.",
  revocationUnconfirmed:
    "Could not confirm disconnection. Revoke access in Cove under Settings → General → Desktop apps.",
  invalidPrompt: "Enter a prompt of up to 12,000 characters.",
  modelUnavailable: "Refresh models and choose an installed model for this tool.",
  permissionDenied: "Pair again with this tool enabled in Cove.",
  invalidFile: "Check the file type, size and contents.",
  invalidQuery: "Enter a search query of up to 400 characters.",
  invalidImagePrompt: "Enter an image description of up to 1,000 characters.",
  processingFailed: "The local model could not process this input.",
  busy: "Wait for the current request to stop before starting another.",
  unavailable: "Check that Cove is running and supports desktop apps.",
  incomplete: "Generation stopped before the answer was complete.",
  draftUnavailable: "Check Quick Panel before retrying. Cove could not confirm the draft.",
  invalidDraft: "Enter nonempty text up to 60,000 UTF-8 bytes.",
  invalidKey: "Use a short storage key starting with a letter or number.",
  valueTooLarge: "A stored value can be at most 4 MiB.",
  storageUnavailable: "The app's private storage is unavailable.",
};

export type CoveErrorCode = keyof typeof messages;

/** No service response body, pairing code or transport credentials are included. */
export class CoveError extends Error {
  constructor(
    readonly code: CoveErrorCode,
    /** A one-time pairing code was redeemed before failure. */ readonly codeConsumed = false,
  ) {
    super(messages[code]);
    this.name = "CoveError";
  }
}
