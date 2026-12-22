import type { CoveSDK } from "@tokenfunplus/cove-sdk";

const source = document.querySelector<HTMLTextAreaElement>("#source")!;
const language = document.querySelector<HTMLSelectElement>("#language")!;
const translate = document.querySelector<HTMLButtonElement>("#translate")!;
const stop = document.querySelector<HTMLButtonElement>("#stop")!;
const sample = document.querySelector<HTMLButtonElement>("#sample")!;
const result = document.querySelector<HTMLTextAreaElement>("#result")!;
const status = document.querySelector("#status")!;

export function showError(error: unknown) {
  status.textContent = error instanceof Error ? error.message : "Translation failed.";
}

export async function start(cove: CoveSDK, hint = "Choose a language, then translate on this device.") {
  await cove.ready;
  let busy = false;
  let message = hint;
  function refresh() {
    const available = cove.supports("ai.generateLocal");
    translate.disabled = busy || !available || !source.value.trim();
    stop.hidden = !busy || !cove.supports("ai.cancel");
    source.readOnly = language.disabled = sample.disabled = busy;
    status.textContent = available || busy ? message : "Local generation is unavailable in this view.";
  }

  cove.ui.onContextChange(refresh);
  sample.onclick = () => {
    source.value = "Where is the nearest train station?";
    source.dispatchEvent(new Event("input"));
  };
  source.oninput = language.onchange = () => {
    result.value = "";
    message = hint;
    refresh();
  };
  stop.onclick = async () => {
    stop.disabled = true;
    try {
      await cove.ai.cancel();
    } catch (error) {
      stop.disabled = false;
      if (busy) {
        message = error instanceof Error ? error.message : "Could not stop translation.";
        refresh();
      }
    }
  };
  translate.onclick = async () => {
    busy = true;
    stop.disabled = false;
    result.value = "";
    message = "Translating…";
    refresh();
    try {
      const target = language.value === "Chinese" ? "Simplified Chinese" : language.value;
      const prompt =
        `Translate the following text into ${language.value}. ` +
        `Write the entire translation in ${target}, including greetings. ` +
        "Output only the translated text.\n\n" +
        source.value.trim();
      result.value = await cove.ai.generateLocal(prompt);
      message = "Review the translation before using it.";
    } catch (error) {
      message = error instanceof Error ? error.message : "Translation failed.";
    } finally {
      busy = false;
      refresh();
    }
  };
}
