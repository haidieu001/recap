const { contextBridge, ipcRenderer } = require("electron");

// Token + cổng backend do main tiêm qua additionalArguments (--vs-token= / --vs-port=).
const _arg = (name) => {
  const a = process.argv.find((x) => x.startsWith(name + "="));
  return a ? a.slice(name.length + 1) : "";
};
const _token = _arg("--vs-token");
const _port = _arg("--vs-port") || "8765";

contextBridge.exposeInMainWorld("vs", {
  api: "http://127.0.0.1:" + _port,
  token: _token,
  pickOpen: (opts) => ipcRenderer.invoke("pick-open", opts),
  pickSave: (opts) => ipcRenderer.invoke("pick-save", opts),
  pickFolder: () => ipcRenderer.invoke("pick-folder"),
  openExternal: (url) => ipcRenderer.invoke("open-external", url),
  loginGemini: () => ipcRenderer.invoke("login-gemini"),
  loginYoutube: () => ipcRenderer.invoke("login-youtube"),
  loginDouyin: () => ipcRenderer.invoke("login-douyin"),
});
