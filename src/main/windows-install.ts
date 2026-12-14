import { execFile } from "node:child_process";
import { lstatSync } from "node:fs";
import { win32 } from "node:path";
import type { App } from "electron";

// Only the installed copy may invoke Squirrel. A preview or development build
// must never use an unrelated Update.exe found next to its parent directory.
function installedUpdater(app: App): string | undefined {
  if (!app.isPackaged || process.platform !== "win32" || !process.env.LOCALAPPDATA) return;
  const root = win32.join(process.env.LOCALAPPDATA, "youtube_music_desktop_app");
  const expected = win32.join(root, `app-${app.getVersion()}`, "youtube-music-desktop-app.exe");
  if (win32.relative(expected, process.execPath) !== "") return;
  const updater = win32.join(root, "Update.exe");
  try {
    if (lstatSync(updater).isFile()) return updater;
  } catch {
    // An incomplete installation or a locked file must not prevent normal startup.
  }
}

export function installedWindowsApp(app: App): boolean {
  return installedUpdater(app) !== undefined;
}

export function handleInstallerEvent(app: App): boolean {
  const command = process.argv[1];
  if (process.platform !== "win32" || !["--squirrel-install", "--squirrel-updated", "--squirrel-uninstall", "--squirrel-obsolete"].includes(command))
    return false;

  const updater = installedUpdater(app);
  if (!updater || command === "--squirrel-obsolete") {
    app.quit();
    return true;
  }

  const removing = command === "--squirrel-uninstall";
  if (removing && app.isDefaultProtocolClient("ytmd")) app.removeAsDefaultProtocolClient("ytmd");
  const shortcut = removing ? "--removeShortcut" : "--createShortcut";
  // No shell or forwarded command-line arguments. Finish within Squirrel's callback window.
  try {
    execFile(updater, [`${shortcut}=${win32.basename(process.execPath)}`], { timeout: 8000 }, error => {
      if (error) app.exit(1);
      else app.quit();
    });
  } catch {
    app.exit(1);
  }
  return true;
}
