// See the Electron documentation for details on how to use preload scripts:
// https://www.electronjs.org/docs/latest/tutorial/process-model#preload-scripts

import { contextBridge, ipcRenderer, webUtils } from "electron";
import Store from "../../store-ipc/store";
import { MemoryStoreSchema, SettingsSnapshot } from "~shared/store/schema";
import { WindowsEventArguments } from "~shared/types";
import MemoryStore from "../../store-ipc/memory-store";

const store = new Store<SettingsSnapshot>();
const memoryStore = new MemoryStore<MemoryStoreSchema>();

contextBridge.exposeInMainWorld("ytmd", {
  runtime: { electron: process.versions.electron, platform: process.platform, arch: process.arch },
  verifyDownload: () => ipcRenderer.invoke("app:verifyDownload"),
  isDarwin: process.platform === "darwin",
  isLinux: process.platform === "linux",
  isWindows: process.platform === "win32",
  memoryStore: {
    set: (key: string, value: unknown) => memoryStore.set(key, value),
    onStateChanged: memoryStore.onStateChanged.bind(memoryStore)
  },
  store: {
    set: (key: string, value: unknown) => store.set(key, value),
    setMany: store.setMany.bind(store),
    get: (key: keyof SettingsSnapshot) => store.get(key),
    onDidAnyChange: (callback: (newState: SettingsSnapshot, oldState: SettingsSnapshot) => void) => store.onDidAnyChange(callback)
  },
  listCompanions: () => ipcRenderer.invoke("companions:list"),
  revokeCompanion: (id: string) => ipcRenderer.invoke("companions:revoke", id),
  onCompanionsChanged: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on("companions:changed", listener);
    return () => ipcRenderer.removeListener("companions:changed", listener);
  },
  setListenBrainzToken: (value: string | null) => ipcRenderer.invoke("listenBrainz:setToken", value),
  restartApplication: () => ipcRenderer.send("settingsWindow:restartapplication"),
  restartApplicationForUpdate: () => ipcRenderer.send("app:restartApplicationForUpdate"),
  minimizeWindow: () => ipcRenderer.send("settingsWindow:minimize"),
  maximizeWindow: () => ipcRenderer.send("settingsWindow:maximize"),
  restoreWindow: () => ipcRenderer.send("settingsWindow:restore"),
  closeWindow: () => ipcRenderer.send("settingsWindow:close"),
  handleWindowEvents: (callback: (event: Electron.IpcRendererEvent, args: WindowsEventArguments) => void) => {
    ipcRenderer.on("settingsWindow:stateChanged", callback);
    return () => ipcRenderer.removeListener("settingsWindow:stateChanged", callback);
  },
  getAppVersion: async (): Promise<string> => await ipcRenderer.invoke("app:getVersion"),
  openRepository: () => ipcRenderer.send("app:openRepository"),
  checkForUpdates: () => ipcRenderer.send("app:checkForUpdates"),
  openReleases: () => ipcRenderer.send("app:openReleases"),
  getTrueFilePath: (file: File) => webUtils.getPathForFile(file),
  listPlugins: async () => await ipcRenderer.invoke("plugins:list")
});
