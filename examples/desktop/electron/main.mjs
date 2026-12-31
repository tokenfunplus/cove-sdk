import { app, BrowserWindow, ipcMain } from "electron";
import { fileURLToPath } from "node:url";
import { createDraftSession } from "./drafts.mjs";

const page = new URL("../ui/index.html", import.meta.url);
// Let the main module finish loading before Electron emits ready.
app
  .whenReady()
  .then(async () => {
    const window = new BrowserWindow({
      width: 680,
      height: 600,
      minWidth: 480,
      minHeight: 500,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        preload: fileURLToPath(new URL("./preload.cjs", import.meta.url)),
      },
    });
    const contents = window.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", event => event.preventDefault());
    contents.session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    const write = createDraftSession(app);
    ipcMain.handle("draft", async (event, code, prompt) => {
      if (
        event.sender !== contents ||
        event.senderFrame !== contents.mainFrame ||
        event.senderFrame.url !== page.href
      ) {
        return { error: "Only the local draft window can request generation." };
      }
      return write(code, prompt);
    });
    app.on("window-all-closed", () => app.quit());
    await window.loadFile(fileURLToPath(page));
  })
  .catch(() => {
    console.error("Could not open the local draft window.");
    app.exit(1);
  });
