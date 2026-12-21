import type { CoveSDK } from "@cove/sdk";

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
  function refresh() {
    const available = cove.supports("ai.generateLocal");
    translate.disabled = busy || !available || !source.value.trim();
    stop.hidden = !busy || !cove.supports("ai.cancel");
    source.readOnly = language.disabled = sample.disabled = busy;
    if (!busy) status.textContent = available ? hint : "Local generation is unavailable in this view.";
  }

  cove.ui.onContextChange(refresh);
  sample.onclick = () => {
    source.value = "Where is the nearest train station?";
    source.dispatchEvent(new Event("input"));
  };
  source.oninput = language.onchange = () => {
    result.value = "";
    refresh();
  };
  stop.onclick = async () => {
    stop.disabled = true;
    try {
      await cove.ai.cancel();
    } catch (error) {
      stop.disabled = false;
      showError(error);
    }
  };
  translate.onclick = async () => {
    busy = true;
    refresh();
    stop.disabled = false;
    result.value = "";
    status.textContent = "Translating…";
    try {
      const prompt =
        "Translate the following text into " +
        language.value +
        ". Return only the translation.\n\n" +
        source.value.trim();
      result.value = await cove.ai.generateLocal(prompt);
      busy = false;
      refresh();
      status.textContent = "Review the translation before using it.";
    } catch (error) {
      busy = false;
      refresh();
      showError(error);
    }
  };
}
