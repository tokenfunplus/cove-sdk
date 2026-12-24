import type { CoveSDK } from "@tokenfunplus/cove-sdk";

type Block = { title: string; date: string; time: string; minutes: string };

function validate({ title, date, time, minutes }: Record<string, unknown>): Block {
  if (typeof title !== "string" || !title.trim() || Array.from(title).length > 96 || /[\r\n\0]/.test(title))
    throw new Error("Enter a one-line title of up to 96 characters.");
  if (
    typeof date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    date.startsWith("0000") ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw new Error("Choose a valid date.");
  if (typeof time !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))
    throw new Error("Choose a local start time.");
  if (typeof minutes !== "string" || !/^[1-9]\d{0,2}$/.test(minutes) || Number(minutes) > 720)
    throw new Error("Enter a duration of 1–720 minutes.");
  return { title, date, time, minutes };
}

function message(text: string) {
  document.querySelector("#status")!.textContent = text;
}

export function showError(error: unknown) {
  message(error instanceof Error ? error.message : "Could not open Timebox.");
}

export async function start(cove: CoveSDK) {
  const editor = document.querySelector<HTMLFieldSetElement>("#editor")!;
  const save = document.querySelector<HTMLButtonElement>("#save")!;
  const discard = document.querySelector<HTMLButtonElement>("#discard")!;
  const fields = {
    title: document.querySelector<HTMLInputElement>("#title")!,
    date: document.querySelector<HTMLInputElement>("#date")!,
    time: document.querySelector<HTMLInputElement>("#time")!,
    minutes: document.querySelector<HTMLInputElement>("#minutes")!,
  };
  let dirty = false;
  let saved: Block | undefined;

  function display(block?: Block) {
    fields.title.value = block?.title ?? "";
    fields.date.value = block?.date ?? "";
    fields.time.value = block?.time ?? "";
    fields.minutes.value = block?.minutes ?? "30";
  }

  function refresh(changed: boolean, text: string) {
    dirty = changed;
    discard.disabled = save.disabled = !dirty;
    save.textContent = saved ? "Replace saved block" : "Save block";
    message(text);
  }

  await cove.ready;
  if (!["sql.migrate", "sql.query", "sql.execute"].every(method => cove.supports(method)))
    throw new Error("Open Timebox in a writable Cove page or panel.");

  await cove.sql.migrate([
    [{ sql: "CREATE TABLE block (id INTEGER PRIMARY KEY, title TEXT, date TEXT, time TEXT, minutes TEXT)" }],
  ]);
  const [row] = await cove.sql.query("SELECT title, date, time, minutes FROM block WHERE id = 1");
  if (row) saved = validate(row);
  display(saved);
  refresh(false, saved ? "Showing your saved block." : "Enter a block or bring one in from Tasks.");

  // Matching a panel suggestion does not run an action. Only a reviewed handoff supplies fields.
  if (cove.supports("actions.register")) {
    cove.actions.register("schedule.prepare", async input => {
      if (dirty) throw new Error("Save or discard your edits before preparing another block.");
      const block = validate(input);
      display(block);
      refresh(true, "Review the proposed block before saving.");
      return { text: "Timebox received the proposed block for review." };
    });
  }

  editor.oninput = () => refresh(true, "Unsaved changes.");
  discard.onclick = () => {
    display(saved);
    refresh(false, "Changes discarded.");
  };
  save.onclick = async () => {
    if (!dirty || editor.disabled) return;
    editor.disabled = true;
    try {
      const block = validate({
        title: fields.title.value,
        date: fields.date.value,
        time: fields.time.value,
        minutes: fields.minutes.value,
      });
      await cove.sql.execute(
        "INSERT OR REPLACE INTO block (id, title, date, time, minutes) VALUES (1, ?, ?, ?, ?)",
        [block.title, block.date, block.time, block.minutes],
      );
      saved = block;
      refresh(false, "Saved in Timebox.");
    } catch (error) {
      showError(error);
    } finally {
      editor.disabled = false;
    }
  };
  editor.disabled = false;
}
