import { ipcRenderer } from "electron";

if (process.type !== "renderer") {
  throw new Error("This module can only be used from the renderer process");
}

export default class MemoryStore<TSchema> {
  public set(key: string, value?: unknown) {
    return ipcRenderer.send("memoryStore:set", key, value);
  }

  public onStateChanged(callback: (state: TSchema) => void) {
    const listener = (_event: Electron.IpcRendererEvent, state: TSchema) => callback(state);
    ipcRenderer.on("memoryStore:stateChanged", listener);
    ipcRenderer.send("memoryStore:subscribe");
    return () => ipcRenderer.removeListener("memoryStore:stateChanged", listener);
  }
}
