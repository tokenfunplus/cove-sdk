const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktop", {
  generate: (code, prompt) => ipcRenderer.invoke("draft", code, prompt),
});
