import { app } from "electron";
import { handleInstallerEvent } from "./windows-install";

// Keep maintenance callbacks out of normal startup, before Electron's ready event.
if (!handleInstallerEvent(app)) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("./application");
}
