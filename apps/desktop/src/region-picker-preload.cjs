/**
 * The picker window's bridge: what to say, and the person's answer. It can ask for nothing else, and the main process
 * takes one answer per window.
 */

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("clarkcantPicker", {
  describe: () => ipcRenderer.invoke("picker:describe"),
  confirm: (rect) => ipcRenderer.invoke("picker:confirm", { x: rect.x, y: rect.y, width: rect.width, height: rect.height }),
  next: () => ipcRenderer.invoke("picker:next"),
  stop: () => ipcRenderer.invoke("picker:stop"),
});
