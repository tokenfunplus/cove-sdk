import { createMockCove } from "@tokenfunplus/cove-sdk/mock";
import { showError, start } from "./app.js";

document.querySelector("#mode")!.textContent = "Mock preview";
document.querySelector<HTMLElement>("#demo")!.hidden = false;
document.querySelector<HTMLButtonElement>("#sample")!.onclick = () => {
  const notes = document.querySelector<HTMLTextAreaElement>("#notes")!;
  notes.value = [
    "The prototype is ready for testing. The team finished the mobile layout this morning.",
    "Sam will collect feedback by Friday. Three readers volunteered to try the first version.",
    "We will review the results on Monday. Please add any last questions before then.",
  ].join("\n");
  notes.dispatchEvent(new Event("input"));
};

const mock = createMockCove({
  handlers: {
    "ai.generateLocal": prompt =>
      prompt
        .slice(prompt.indexOf("\n\n") + 2)
        .split("\n")
        .filter(line => line.trim())
        .slice(0, 3)
        .map(line => "• " + line.trim().split(/(?<=[.!?])\s+/)[0])
        .join("\n"),
    "chat.addToDraft": text => {
      document.querySelector<HTMLElement>("#preview")!.hidden = false;
      document.querySelector("pre")!.textContent += text + "\n";
      return { ok: true };
    },
  },
});
start(mock).catch(showError);
