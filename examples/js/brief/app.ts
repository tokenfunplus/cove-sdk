import type { CoveSDK } from "@tokenfunplus/cove-sdk";

const notes = document.querySelector<HTMLTextAreaElement>("#notes")!;
const result = document.querySelector<HTMLTextAreaElement>("#result")!;
const generate = document.querySelector<HTMLButtonElement>("#generate")!;
const cancel = document.querySelector<HTMLButtonElement>("#cancel")!;
const draft = document.querySelector<HTMLButtonElement>("#draft")!;
const status = document.querySelector("#status")!;

export function showError(error: unknown) {
  status.textContent = error instanceof Error ? error.message : "Could not complete the request.";
}

export async function start(cove: CoveSDK) {
  await cove.ready;
  let busy = false;
  let adding = false;
  const refresh = () => {
    generate.disabled = adding || busy || !notes.value.trim() || !cove.supports("ai.generateLocal");
    cancel.hidden = !busy || !cove.supports("ai.cancel");
    notes.readOnly = result.readOnly = busy || adding;
    draft.hidden = !cove.supports("chat.addToDraft");
    draft.disabled = adding || busy || !result.value.trim();
  };

  cove.ui.onContextChange(refresh);
  notes.oninput = result.oninput = refresh;
  status.textContent = cove.supports("ai.generateLocal")
    ? "Check the summary before sharing."
    : "Open Brief on a Mac with local generation support.";

  generate.onclick = async () => {
    busy = true;
    cancel.disabled = false;
    refresh();
    status.textContent = "Summarizing…";
    try {
      result.value = await cove.ai.generateLocal(
        "Summarize these notes in three concise bullets.\n\n" + notes.value,
      );
      status.textContent = "Ready to review.";
    } catch (error) {
      showError(error);
    } finally {
      busy = false;
      refresh();
    }
  };
  cancel.onclick = async () => {
    cancel.disabled = true;
    try {
      await cove.ai.cancel();
    } catch (error) {
      cancel.disabled = false;
      showError(error);
    }
  };
  draft.onclick = async () => {
    adding = true;
    refresh();
    try {
      await cove.chat.addToDraft(result.value);
      status.textContent = "Added to the draft. Review it in Chat before sending.";
    } catch (error) {
      showError(error);
    } finally {
      adding = false;
      refresh();
    }
  };
}
