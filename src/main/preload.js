const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("examApi", {
  bootstrap: () => ipcRenderer.invoke("app:bootstrap"),
  login: (payload) => ipcRenderer.invoke("auth:login", payload),
  createAttempt: (payload) => ipcRenderer.invoke("exam:create-attempt", payload),
  syncAttemptState: (payload) => ipcRenderer.invoke("exam:sync-state", payload),
  saveProgress: (payload) => ipcRenderer.invoke("exam:save-progress", payload),
  submitAttempt: (payload) => ipcRenderer.invoke("exam:submit", payload),
  setExamRunning: (running) => ipcRenderer.invoke("exam:set-running", running),
  closeApp: () => ipcRenderer.invoke("app:close")
});

