// See the Electron documentation for details on how to use preload scripts:
// https://www.electronjs.org/docs/latest/tutorial/process-model#preload-scripts

import { contextBridge, ipcRenderer } from "electron";
import { WindowsEventArguments } from "~shared/types";
import { COMPANION_APP_NAME_ARGUMENT } from "../../../shared/integrations/companion-server/types";

const requestId = process.argv[process.argv.length - 3];
const appName = decodeAppName(process.argv[process.argv.length - 2]);
const code = process.argv[process.argv.length - 1];

function decodeAppName(argument: string | undefined): string {
  if (!argument?.startsWith(COMPANION_APP_NAME_ARGUMENT)) return "";
  try {
    return decodeURIComponent(argument.slice(COMPANION_APP_NAME_ARGUMENT.length));
  } catch {
    return "";
  }
}

contextBridge.exposeInMainWorld("ytmd", {
  sendResult: (result: boolean) => ipcRenderer.send(`companionAuthorization:result:${requestId}`, result),
  getAppName: async () => appName,
  getCode: async () => code,
  minimizeWindow: () => ipcRenderer.send(`companionWindow:minimize:${requestId}`),
  maximizeWindow: () => ipcRenderer.send(`companionWindow:maximize:${requestId}`),
  restoreWindow: () => ipcRenderer.send(`companionWindow:restore:${requestId}`),
  closeWindow: () => ipcRenderer.send(`companionWindow:close:${requestId}`),
  handleWindowEvents: (callback: (event: Electron.IpcRendererEvent, args: WindowsEventArguments) => void) =>
    ipcRenderer.on(`companionWindow:stateChanged:${requestId}`, callback)
});
