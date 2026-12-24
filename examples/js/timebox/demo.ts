import { createMockCove } from "@tokenfunplus/cove-sdk/mock";
import { showError, start } from "./app.js";

const cove = createMockCove({
  context: { surface: "panel" },
  handlers: {
    "sql.migrate": () => undefined,
    "sql.query": () => [],
    "sql.execute": () => ({ changes: 1 }),
  },
});

async function demo() {
  await start(cove);
  document.querySelector("#scope")!.textContent = "Demo · resets on reload";
  const sample = document.querySelector<HTMLButtonElement>("#sample")!;
  sample.hidden = false;
  sample.onclick = async () => {
    try {
      await cove.mock.invoke("schedule.prepare", {
        title: "Design review",
        date: "2030-05-20",
        time: "15:30",
        minutes: "45",
      });
    } catch (error) {
      showError(error);
    }
  };
}

demo().catch(showError);
