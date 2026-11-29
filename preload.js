const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("aetherAPI", {
  getState: () => ipcRenderer.invoke("get-state"),
  addGameProcess: (exeName) => ipcRenderer.invoke("add-game-process", exeName),
  removeGameProcess: (exeName) => ipcRenderer.invoke("remove-game-process", exeName),
  updateSettings: (settings) => ipcRenderer.invoke("update-settings", settings),
  checkForUpdates: () => ipcRenderer.invoke("check-for-updates"),
  onTrackerUpdate: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on("tracker-update", listener);
    return () => ipcRenderer.removeListener("tracker-update", listener);
  },
  onUpdateStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("update-status", listener);
    return () => ipcRenderer.removeListener("update-status", listener);
  }
});