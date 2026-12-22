import { createMockCove } from "@tokenfunplus/cove-sdk/mock";
import { showError, start } from "./app.js";

const phrases: Record<string, string> = {
  Chinese: "\u6700\u8fd1\u7684\u706b\u8f66\u7ad9\u5728\u54ea\u91cc\uff1f",
  Spanish: "\u00bfD\u00f3nde est\u00e1 la estaci\u00f3n de tren m\u00e1s cercana?",
  French: "O\u00f9 se trouve la gare la plus proche ?",
};
const mock = createMockCove({
  handlers: {
    "ai.generateLocal": prompt => {
      const language = prompt.match(/^Translate the following text into (\w+)\./)?.[1];
      const translation = language && phrases[language];
      if (
        !translation ||
        prompt.split("\n\n").slice(1).join("\n\n") !== "Where is the nearest train station?"
      )
        throw new Error(
          "This mock only translates the sample. Open the app in Cove to translate other text.",
        );
      return translation;
    },
  },
});
document.querySelector("#mode")!.textContent = "Mock preview";
start(mock, "Choose Try a sample to preview a translation without a model.").catch(showError);
