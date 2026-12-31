const byId = id => document.getElementById(id);
const form = document.querySelector("form");
const code = byId("code");
const prompt = byId("prompt");
const connect = byId("connect");
const model = byId("model");
const refresh = byId("refresh");
const disconnect = byId("disconnect");
const generate = byId("generate");
const cancel = byId("cancel");
const connection = byId("connection");
const output = byId("output");
const statusLabel = byId("status");
const closeFailure = byId("closeFailure");
const retryQuit = byId("retryQuit");
const forceQuit = byId("forceQuit");
const tauri = window.__TAURI__?.core;
byId("host").textContent = tauri ? "Tauri" : "Electron";
connect.hidden = !tauri;

let session = "disconnected";
let nextId = 1;
let active;
let lastDraft = "";
let notice = "";
let warning = false;
let revokeWarning = false;

function update() {
  const pairing = session === "disconnected";
  const connected = session === "connected";
  const pending = session === "retry" || session === "closing";
  const busy = !!active || session === "closing";
  const length = [...prompt.value].length;
  const invalid =
    length > 12000
      ? "Shorten the prompt to 12,000 characters."
      : prompt.value.includes("\0")
        ? "Remove null characters from the prompt."
        : "";
  byId("counter").textContent = length.toLocaleString("en-US") + " / 12,000";
  byId("counter").classList.toggle("warning", !!invalid);
  prompt.setAttribute("aria-invalid", String(!!invalid));
  byId("pairing").hidden = !pairing;
  byId("session").hidden = pairing;
  connection.textContent = !tauri
    ? "Single use"
    : pending
      ? "Disconnect pending"
      : connected
        ? "Connected"
        : "Not connected";
  connection.classList.toggle("active", connected);
  connection.classList.toggle("warning", pending);
  code.disabled = busy || !pairing;
  connect.disabled = code.disabled || !code.value.trim();
  prompt.readOnly = busy;
  model.disabled = refresh.disabled = busy || !connected;
  disconnect.textContent = pending ? "Retry disconnect" : "Disconnect";
  disconnect.disabled = busy;
  byId("sessionHint").hidden = pending;
  cancel.hidden = !tauri || !active || active.method === "disconnect";
  cancel.textContent = active?.method === "generate" ? "Stop" : "Cancel";
  cancel.disabled = !!active?.stopping;
  generate.hidden = !cancel.hidden;
  generate.disabled =
    busy || !!invalid || !prompt.value.trim() || (tauri ? !connected || !model.value : !code.value.trim());
  const hint = !tauri
    ? "Uses the first local model, then disconnects."
    : connected
      ? "Ready to write on this Mac."
      : "Connect to choose a local model.";
  statusLabel.classList.toggle("warning", warning || !!invalid);
  statusLabel.textContent = busy || warning ? notice : invalid || notice || hint;
}

function showText(text) {
  const atEnd = output.scrollHeight - output.scrollTop - output.clientHeight < 24;
  output.textContent = text;
  if (atEnd) output.scrollTop = output.scrollHeight;
}

function closeFailed({ payload }) {
  // The native close attempt supersedes any pending command and its channel.
  if (active?.method === "generate") showText(lastDraft);
  active = undefined;
  session = "closing";
  if (payload.codeConsumed) code.value = "";
  notice = "Disconnect pending.";
  warning = true;
  update();
  retryQuit.hidden = !payload.retryDisconnect;
  retryQuit.disabled = forceQuit.disabled = false;
  byId("closeMessage").textContent = payload.retryDisconnect
    ? "Cove could not confirm disconnection. Retry before quitting, or revoke access in Cove under Settings → General → Desktop apps."
    : "Revoke access in Cove under Settings → General → Desktop apps. This window no longer has the credentials to retry.";
  // Present the warning in the same document so WKWebView exposes the actions.
  form.hidden = document.querySelector("section").hidden = true;
  if (closeFailure.hidden) {
    closeFailure.hidden = false;
    form.before(closeFailure);
  }
  (payload.retryDisconnect ? retryQuit : byId("closeTitle")).focus();
}

async function finishQuit(method) {
  retryQuit.disabled = forceQuit.disabled = true;
  byId("closeMessage").textContent = method === "disconnect" ? "Disconnecting…" : "Quitting…";
  try {
    await tauri.invoke(method);
  } catch (error) {
    closeFailed({ payload: { retryDisconnect: !retryQuit.hidden, ...error } });
  }
}
closeFailure.addEventListener("keydown", event => {
  if (event.key !== "Tab") return;
  event.preventDefault();
  (document.activeElement === forceQuit && !retryQuit.hidden ? retryQuit : forceQuit).focus();
});
retryQuit.addEventListener("click", () => finishQuit("disconnect"));
forceQuit.addEventListener("click", () => finishQuit("force_quit"));

// Install the close handler before accepting a one-time code.
const listenerReady =
  tauri &&
  window.__TAURI__.event.listen("close-failed", closeFailed).then(
    () => true,
    () => false,
  );

async function request(operation) {
  const { method, operationId } = operation;
  if (!tauri) {
    const reply = await window.desktop.generate(code.value.trim(), prompt.value);
    if (reply.error) throw reply;
    return reply;
  }
  if (method === "disconnect") return tauri.invoke(method);
  if (method === "connect") {
    if (!(await listenerReady)) throw "Restart the app to enable connection cleanup.";
    if (active !== operation || operation.stopping) throw { code: "cancelled" };
    return tauri.invoke(method, { code: code.value.trim(), operationId });
  }
  if (method === "refresh_models") return tauri.invoke(method, { operationId });
  const onUpdate = new tauri.Channel();
  onUpdate.onmessage = text => {
    if (active === operation && !operation.stopping) showText(text);
  };
  return tauri.invoke("generate", { prompt: prompt.value, modelId: model.value, operationId, onUpdate });
}

function finish(method, reply) {
  if (method === "disconnect") {
    session = "disconnected";
    model.replaceChildren();
    notice = "Disconnected. Use a new code to reconnect.";
  } else if (method === "generate") {
    if (!tauri) code.value = "";
    lastDraft = reply.text;
    showText(lastDraft);
    warning = revokeWarning = Boolean(reply.warning);
    notice = reply.warning ?? (tauri ? "Draft ready." : "Disconnected. Use a new code for another draft.");
  } else {
    const selected = model.value;
    model.replaceChildren(...reply.models.map(({ id, name }) => new Option(name || id, id)));
    if (reply.models.some(item => item.id === selected)) model.value = selected;
    session = "connected";
    code.value = "";
    notice = method === "connect" ? "" : "Models refreshed.";
  }
}

function fail(method, error) {
  if (method === "generate") showText(lastDraft);
  if (error?.codeConsumed) code.value = "";
  if (tauri && typeof error?.connected === "boolean") {
    session = error.retryDisconnect ? "retry" : error.connected ? "connected" : "disconnected";
  }
  const stopped = error?.code === "cancelled";
  warning = !stopped;
  revokeWarning =
    error?.code === "revocationUnconfirmed" || error?.revocationUnconfirmed || session === "retry";
  if (stopped) notice = method === "generate" ? "Generation stopped." : "Cancelled.";
  else if (tauri && typeof error?.connected === "boolean") notice = error.message;
  else if (!tauri && error?.error) notice = error.error;
  else notice = typeof error === "string" ? error : "Could not complete the local request.";
}

async function run(method, message) {
  if (active || session === "closing") return;
  const operation = { method, operationId: nextId++ };
  active = operation;
  notice = message;
  warning = revokeWarning = false;
  update();
  try {
    const reply = await request(operation);
    if (active !== operation) return;
    if (operation.stopping) {
      // Stop can race the final IPC response after native work has completed.
      if (method === "connect") {
        code.value = "";
        await tauri.invoke("disconnect");
      }
      throw { code: "cancelled" };
    }
    finish(method, reply);
  } catch (error) {
    if (active === operation) fail(method, error);
  } finally {
    if (active === operation) {
      active = undefined;
      update();
    }
  }
}

connect.addEventListener("click", () => run("connect", "Connecting to Cove…"));
refresh.addEventListener("click", () => run("refresh_models", "Refreshing models…"));
disconnect.addEventListener("click", () => run("disconnect", "Disconnecting…"));
cancel.addEventListener("click", async () => {
  const operation = active;
  if (!operation || operation.stopping) return;
  operation.stopping = true;
  notice = "Stopping…";
  update();
  try {
    await tauri.invoke("cancel", { operationId: operation.operationId });
  } catch {
    if (active !== operation) return;
    operation.stopping = false;
    notice = "Could not stop. Try again.";
    warning = true;
    update();
  }
});

form.addEventListener("input", () => {
  if (!active && !revokeWarning) {
    notice = "";
    warning = false;
  }
  update();
});
code.addEventListener("keydown", event => {
  if (tauri && event.key === "Enter" && !event.isComposing) {
    event.preventDefault();
    connect.click();
  }
});
prompt.addEventListener("keydown", event => {
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !event.isComposing) {
    event.preventDefault();
    form.requestSubmit();
  }
});
form.addEventListener("submit", event => {
  event.preventDefault();
  update();
  if (!generate.disabled) run("generate", "Writing on this Mac…");
});
update();
