import type { AutoUpdater } from "electron";
import type { UpdateState } from "../shared/store/schema";

// Keep the same guard and state for startup, periodic and manual checks.
export function createUpdater(
  updater: AutoUpdater,
  feed: string,
  installed: () => boolean,
  firstRun: boolean,
  notify: (state: UpdateState, error?: unknown) => void
) {
  let state: UpdateState = "idle";
  const readyAt = firstRun ? Date.now() + 10_000 : 0;
  const change = (next: UpdateState, error?: unknown) => {
    state = next;
    notify(state, error);
  };

  updater.on("update-available", () => change("downloading"));
  updater.on("update-not-available", () => change("current"));
  updater.on("update-downloaded", () => change("ready"));
  updater.on("error", error => change("error", error));

  function withInstaller(action: () => void) {
    try {
      if (!installed()) throw new Error("Windows updater is unavailable");
      action();
    } catch (error) {
      change("error", error);
    }
  }

  return {
    check() {
      if (state !== "idle" && state !== "current" && state !== "error") return;
      change("checking");
      const request = () =>
        withInstaller(() => {
          updater.setFeedURL({ url: feed });
          updater.checkForUpdates();
        });
      // Squirrel holds an update lock immediately after installation.
      const delay = readyAt - Date.now();
      if (delay > 0) setTimeout(request, delay);
      else request();
    },
    restart() {
      if (state !== "ready") return;
      change("restarting");
      withInstaller(() => updater.quitAndInstall());
    }
  };
}
