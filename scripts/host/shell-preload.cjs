const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("pagehand", {
  work: (cmd, args) => ipcRenderer.invoke("ph:knowledge",cmd,args),
  send: (command, arg) => ipcRenderer.send("ph:command", command, arg),
  onState: fn => ipcRenderer.on("ph:state", (_, data) => fn(data)),
  onAddress: fn => ipcRenderer.on("ph:address", () => fn()),
  onInvalid: fn => ipcRenderer.on("ph:invalid", (_, message) => fn(message))
});
