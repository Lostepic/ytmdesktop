import {
  app,
  autoUpdater,
  BrowserWindow,
  clipboard,
  crashReporter,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  MenuItemConstructorOptions,
  nativeImage,
  nativeTheme,
  safeStorage,
  screen,
  session,
  shell,
  Tray,
  WebContentsView
} from "electron";
import Conf from "conf";
import log from "electron-log";
import path from "path";
import fs from "fs/promises";
import { installedWindowsApp } from "./windows-install";
import { createUpdater } from "./updates";
import { verifyDownload } from "./verify-download";
import { listPluginManifests } from "./plugin-manifests";
import { individualSettings, mergeSettings, settingsSnapshot } from "./settings-access";
import { listCompanions, revokeCompanion } from "./integrations/companion-server/api-shared/auth";
import { externalMusicLink, isMusicPage, musicNavigation, musicSettings, redactDiagnosticURLs } from "./music-access";
import { AdMute, setAdBlocking } from "./ad-protection";

import MemoryStore, { expirePairing } from "./memory-store";
import playerStateStore, { PlayerState, VideoState } from "./player-state-store";
import { MemoryStoreSchema, SettingsSnapshot, StoreSchema, ThemePreset, TrayIconStyle } from "../shared/store/schema";

import CompanionServer from "./integrations/companion-server";
import CustomCSS from "./integrations/custom-css";
import DiscordPresence from "./integrations/discord-presence";
import NowPlayingNotifications from "./integrations/notifications";
import VolumeRatio from "./integrations/volume-ratio";
import Enhancements from "./integrations/enhancements";
import { normalizeEqualizerSettings } from "../shared/audio";
import {
  SMALL_DISPLAY_SEARCH_HEIGHT,
  SMALL_DISPLAY_TABS_HEIGHT,
  smallDisplayBrowseEndpoint,
  smallDisplaySearchEndpoint,
  validSmallDisplayCommand
} from "../shared/small-display";
import { smallDisplaySnapshot, smallDisplayQueue } from "./small-display";
import { configureRendererIsolation, isolatedRendererPreferences } from "./renderer-isolation";
import { isCloseWindowShortcut, settingsWindowPlacement, showAuxiliaryWindow, visibleWindowBounds } from "./window-behavior";

// Set by Forge's Vite plugin during development.
declare const ALL_WINDOWS_VITE_DEV_SERVER_URL: string;

declare const YTMD_DISABLE_UPDATES: boolean;
declare const YTMD_UPDATE_FEED_OWNER: string;
declare const YTMD_UPDATE_FEED_REPOSITORY: string;

const assetFolder = path.join(process.env.NODE_ENV === "development" ? path.join(app.getAppPath(), "src/assets") : process.resourcesPath);
const isDarwin = process.platform === "darwin";

let applicationExited = false;
let applicationQuitting = false;
const installedOnWindows = installedWindowsApp(app);
const repository = `${YTMD_UPDATE_FEED_OWNER}/${YTMD_UPDATE_FEED_REPOSITORY}`;
const repositoryUrl = `https://github.com/${repository}`;
const releasesUrl = `${repositoryUrl}/releases/latest`;

// Match the AppUserModelID on the installed Squirrel shortcut for Windows notifications.
if (installedOnWindows) {
  app.setAppUserModelId("com.squirrel.youtube_music_desktop_app.youtube-music-desktop-app");
}

let stateSaverInterval: NodeJS.Timeout | null = null;

//#region   Crash + Error reporting
crashReporter.start({ uploadToServer: false });

log.transports.console.format = "[{processType}][{level}]{text}";
log.transports.file.format = "[{y}-{m}-{d} {h}:{i}:{s}.{ms}][{processType}][{level}]{text}";
log.eventLogger.format = "Electron event {eventSource}#{eventName} observed";

const isSpamLogMessage = (data: unknown): boolean => typeof data === "string" && /third-party cookie will be blocked\./i.test(data);
log.hooks.push((message, transport) => {
  if (transport === log.transports.file && isSpamLogMessage(message.data[0])) return false;
  return {
    ...message,
    data: message.data.map(data => {
      const value = data instanceof Error ? (data.stack ?? data.message) : data;
      return typeof value === "string" ? redactDiagnosticURLs(value) : value;
    })
  };
});

// Logging is main-process only. Do not install a logging preload in remote sessions.
log.errorHandler.startCatching({
  showDialog: false,
  onError({ error, processType, versions }) {
    if (applicationExited) return;
    if (processType === "renderer") return;

    if (stateSaverInterval) clearInterval(stateSaverInterval);

    // This just ensures AggregateError sub errors is being unwrapped properly and logged
    if (error instanceof AggregateError) {
      log.error(error);
      for (const subError of error.errors) {
        log.error(subError);
      }
    } else {
      log.error(error);
    }

    let result = 1; // Default to Exit

    const dialogMessage = redactDiagnosticURLs(
      `Environment Details:\n    ${versions.app}\n    ${versions.electron}\n    ${versions.os}\n\n` +
        `Name: ${error.name}\nMessage: ${error.message}\nCause: ${error.cause ?? "Unknown"}\n\n` +
        `${error.stack}`
    );

    if (!app.isReady()) {
      dialog.showErrorBox(`YouTube Music Desktop App Crashed`, `Application crashed before ready\n\n${dialogMessage}`);
    } else {
      const options = ["Copy to Clipboard and Exit", "Exit"];
      if (!app.isPackaged) {
        options.push("Copy to Clipboard and Continue", "Continue");
      }

      result = dialog.showMessageBoxSync({
        title: "Error",
        message: "YouTube Music Desktop App Crashed",
        detail: dialogMessage,
        type: "error",
        buttons: options
      });

      // Copy to Clipboard
      if (result === 0 || result === 2) {
        clipboard.writeText(`YouTube Music Desktop App Crashed\n\n${dialogMessage}`);
      }
    }

    // Exit
    if (result === 0 || result === 1) {
      applicationExited = true;
      app.exit(1);
    }
  }
});
if (!app.isPackaged) log.eventLogger.startLogging();

Object.assign(console, log.functions);
//#endregion  Crash + Error reporting

log.info("Application launched");

// Enforce sandbox and context isolation on all app renderers.
configureRendererIsolation(app);

// appMenu allows for some basic windows management, editMenu allow for copy and paste shortcuts on MacOS
const template: MenuItemConstructorOptions[] = [{ role: "appMenu", label: "YouTube Music Desktop App" }, { role: "editMenu" }];
const builtMenu = isDarwin ? Menu.buildFromTemplate(template) : null; // null for performance https://www.electronjs.org/docs/latest/tutorial/performance#8-call-menusetapplicationmenunull-when-you-do-not-need-a-default-menu
Menu.setApplicationMenu(builtMenu);

const companionServer = new CompanionServer();
const customCss = new CustomCSS();
const discordPresence = new DiscordPresence();
const enhancements = new Enhancements();
const nowPlayingNotifications = new NowPlayingNotifications();
const ratioVolume = new VolumeRatio();

const ytmViewIntegrationScripts: { [name: string]: { [name: string]: string } } = {};

let mainWindow: BrowserWindow = null;
let preCompactBounds: Electron.Rectangle | null = null;
let settingsWindow: BrowserWindow = null;
let ytmView: WebContentsView = null;
const adMute = new AdMute();
let smallDisplayBrowsing = false;
let lastSmallDisplayState = "";
let smallDisplayQueueOpen = false;
let previousTouchQueue: PlayerState["queue"] | undefined;
let touchQueuePage: number | undefined;
let desktopRendererReported = false;
let ytmRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
let ytmRecentCrashes: number[] = [];
let tray: Tray = null;
let trayContextMenu = null;

enum CloseAction {
  MinimizeToTray,
  Quit,
  Cancel
}

// These variables tend to be changed often so we store it in memory and write on close (less disk usage)
let lastUrl = "";
let lastVideoId = "";
let lastPlaylistId = "";

let ytmViewLoadTimeout: NodeJS.Timeout | null = null;
let ytmViewBoundsUpdateScheduled = false;
let ytmViewAttached = false;

// Single Instances Lock
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.exit(0);
} else {
  app.on("second-instance", (_, commandLine) => {
    if (mainWindow) {
      mainWindow.show();
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }

    handleProtocol(commandLine[commandLine.length - 1]);
  });
}

// Protocol handler
function handleProtocol(url: string) {
  if (!url.startsWith("ytmd://")) return;

  try {
    const protocolUrl = new URL(url);
    const [videoId, playlistId] = protocolUrl.pathname.split("/").filter(Boolean);
    const validIdentifier = (value?: string) => !value || /^[a-zA-Z0-9_-]{6,128}$/.test(value);

    if (protocolUrl.protocol !== "ytmd:" || protocolUrl.hostname !== "play" || !videoId || !validIdentifier(videoId) || !validIdentifier(playlistId)) return;

    log.info("Handling play protocol request");
    ytmView?.webContents.send("remoteControl:execute", "navigate", {
      watchEndpoint: { videoId, playlistId }
    });
  } catch {
    log.warn("Ignored malformed ytmd protocol request");
  }
}

// Development and portable builds must never take over an installed protocol handler.
if (app.isPackaged && (process.platform !== "win32" || installedOnWindows) && !app.isDefaultProtocolClient("ytmd")) {
  app.setAsDefaultProtocolClient("ytmd", process.execPath);
}

// Create the in-memory store for state within the UI
const memoryStore = new MemoryStore<MemoryStoreSchema>();
expirePairing(memoryStore);
memoryStore.onStateChanged(state => {
  for (const window of [mainWindow, settingsWindow]) {
    if (window && !window.webContents.isDestroyed()) window.webContents.send("memoryStore:stateChanged", state);
  }
});
log.info("Created memory store");

const updates =
  !YTMD_DISABLE_UPDATES && installedOnWindows
    ? createUpdater(
        autoUpdater,
        `${releasesUrl}/download`,
        () => installedWindowsApp(app),
        process.argv.includes("--squirrel-firstrun"),
        (state, error) => {
          if (state === "error") log.warn("Application update failed", error);
          memoryStore.set("updateState", state);
        }
      )
    : null;
memoryStore.set("updateState", updates ? "idle" : "disabled");
if (updates) {
  autoUpdater.on("before-quit-for-update", () => {
    applicationQuitting = true;
  });
  setInterval(() => updates.check(), 15 * 60_000);
}

function getIconPath(icon: string) {
  return path.join(assetFolder, `${process.env.NODE_ENV === "development" ? "icons/" : ""}${icon}`);
}
function getControlsIconPath(icon: string) {
  return getIconPath(`${process.env.NODE_ENV === "development" ? "controls/" : ""}${icon}`);
}

function getMainWindowCloseAction(): CloseAction {
  if (store.get("general.hideToTrayOnClose") || isDarwin) return CloseAction.MinimizeToTray;

  const choice = dialog.showMessageBoxSync(mainWindow, {
    type: "question",
    buttons: ["Minimize to tray", "Quit", "Cancel"],
    title: "Close YouTube Music Desktop?",
    message: "Keep music and integrations running in the background?",
    defaultId: 0,
    cancelId: 2,
    noLink: true
  });
  return choice === 0 ? CloseAction.MinimizeToTray : choice === 1 ? CloseAction.Quit : CloseAction.Cancel;
}

function anyShortcutChanged(newState: Readonly<StoreSchema>, oldState: Readonly<StoreSchema>) {
  const current = newState.shortcuts;
  const previous = oldState.shortcuts;
  return (Object.keys(current) as Array<keyof StoreSchema["shortcuts"]>).some(key => current[key] !== previous[key]);
}

const defaultSettings: StoreSchema = {
  metadata: {
    version: 1
  },
  general: {
    disableHardwareAcceleration: false,
    hideToTrayOnClose: false,
    showNotificationOnSongChange: false,
    startOnBoot: false,
    startMinimized: false
  },
  appearance: {
    alwaysShowVolumeSlider: false,
    centeredPlayerControls: false,
    customCSSEnabled: false,
    customCSSPath: null,
    zoom: 100,
    trayIconStyle: TrayIconStyle.Auto,
    themePreset: ThemePreset.Midnight,
    compactMode: false,
    smallDisplayMode: false
  },
  playback: {
    blockAds: false,
    autoSkipAds: true,
    autoMuteAds: true,
    continueWhereYouLeftOff: true,
    continueWhereYouLeftOffPaused: true,
    enableSpeakerFill: false,
    progressInTaskbar: false,
    ratioVolume: false,
    equalizer: normalizeEqualizerSettings(null)
  },
  integrations: {
    companionServerEnabled: false,
    companionServerAuthTokens: null,
    companionServerCORSWildcardEnabled: false,
    discordPresenceEnabled: false,
    discordShowPlaybackButton: true,
    discordActivityDisplay: 1,
    sponsorBlockEnabled: false,
    sponsorBlockSkipIntros: false,
    sponsorBlockSkipOutros: false,
    nowPlayingExportEnabled: false,
    listenBrainzEnabled: false,
    listenBrainzToken: null,
    pluginManagerEnabled: false,
    pluginPermissionGrants: {},
    localTelemetryEnabled: false
  },
  shortcuts: {
    playPause: "",
    next: "",
    previous: "",
    thumbsUp: "",
    thumbsDown: "",
    volumeUp: "",
    volumeDown: "",
    volumeDelta: 10,
    shuffle: "",
    navigateBack: "",
    navigateForward: ""
  },
  state: {
    lastUrl: "https://music.youtube.com/",
    lastPlaylistId: "",
    lastVideoId: "",
    lastVideoProgress: 0,
    windowBounds: null,
    windowMaximized: false
  },
  developer: {
    enableDevTools: false
  }
};

// Create the persistent config store
const store = new Conf<StoreSchema>({
  configName: "config",
  cwd: app.getPath("userData"),
  projectVersion: app.getVersion(),
  watch: true,
  // Without the cache every store.get() re-reads and re-parses config.json from disk, and several
  // run for each player state event. Cached values are frozen: copy before changing one.
  cache: true,
  defaults: defaultSettings,
  beforeEachMigration: (store, context) => {
    log.info(`Performing store migration from ${context.fromVersion} to ${context.toVersion}`);
  },
  migrations: {
    ">=2.0.0": store => {
      // eslint-disable-next-line @typescript-eslint/ban-ts-comment
      // @ts-ignore
      store.delete("integrations.companionServerAuthWindowEnabled");
      // eslint-disable-next-line @typescript-eslint/ban-ts-comment
      // @ts-ignore
      store.delete("state.companionServerAuthWindowEnableTime");
      if (!store.has("appearance.zoom")) {
        store.set("appearance.zoom", 100);
      }
    },
    ">=2.0.7": store => {
      if (!store.has("appearance.trayIconStyle")) {
        store.set("appearance.trayIconStyle", 0);
      }
    }
  }
});
// Last.fm support was removed. Older versions stored its settings, a session key and the
// shared API credentials in config.json, so they are dropped from existing installs.
// This runs before any change listener is registered, so it is silent.
{
  const legacyStore = store as unknown as Conf<Record<string, unknown>>;
  if (legacyStore.has("lastfm")) legacyStore.delete("lastfm");
  if (legacyStore.has("integrations.lastFMEnabled")) legacyStore.delete("integrations.lastFMEnabled");
}
const persistedState = store.get("state");
lastUrl = persistedState.lastUrl;
lastVideoId = persistedState.lastVideoId;
lastPlaylistId = persistedState.lastPlaylistId;

store.onDidAnyChange(async (newState, oldState) => {
  if (settingsWindow !== null && !settingsWindow.webContents.isDestroyed()) {
    settingsWindow.webContents.send("settings:stateChanged", settingsSnapshot(newState), settingsSnapshot(oldState));
    if (newState.integrations.companionServerAuthTokens !== oldState.integrations.companionServerAuthTokens) {
      settingsWindow.webContents.send("companions:changed");
    }
  }

  if (ytmView && !ytmView.webContents.isDestroyed() && isMusicPage(ytmView.webContents.getURL())) {
    ytmView.webContents.send("settings:stateChanged", musicSettings(newState), musicSettings(oldState));
  }
  const muteChanged = newState.playback.autoMuteAds !== oldState.playback.autoMuteAds;
  if (muteChanged) adMute.sync(ytmView?.webContents, newState.playback.autoMuteAds !== false && playerStateStore.getState().adPlaying);
  if (
    mainWindow &&
    (newState.appearance.smallDisplayMode !== oldState.appearance.smallDisplayMode || newState.appearance.themePreset !== oldState.appearance.themePreset)
  ) {
    if (newState.appearance.smallDisplayMode !== oldState.appearance.smallDisplayMode) {
      smallDisplayBrowsing = false;
      smallDisplayQueueOpen = false;
      if (!newState.appearance.smallDisplayMode && mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
    }
    sendSmallDisplayPresentation();
    publishSmallDisplayState(true);
  } else if (muteChanged || newState.playback.autoSkipAds !== oldState.playback.autoSkipAds) {
    publishSmallDisplayState();
  }

  // Setting start on boot in development tends to cause a blank electron executable to start on boot so let's never set that
  if (app.isPackaged && (process.platform !== "win32" || installedWindowsApp(app)) && newState.general.startOnBoot !== oldState.general.startOnBoot) {
    app.setLoginItemSettings({
      openAtLogin: newState.general.startOnBoot
    });
  }

  // General
  if (newState.general.showNotificationOnSongChange && !oldState.general.showNotificationOnSongChange) {
    nowPlayingNotifications.enable();
    log.info("Integration enabled: Now playing notifications");
  } else if (!newState.general.showNotificationOnSongChange && oldState.general.showNotificationOnSongChange) {
    nowPlayingNotifications.disable();
    log.info("Integration disabled: Now playing notifications");
  }

  if (newState.appearance.zoom !== oldState.appearance.zoom) {
    if (ytmView) {
      ytmView.webContents.setZoomFactor(newState.appearance.zoom / 100);
      log.info("Integration update: Zoom Factor");
    }
  }

  // Appearance
  if (newState.appearance.customCSSEnabled) {
    customCss.provide(store, ytmView);
  }
  if (newState.appearance.customCSSEnabled && !oldState.appearance.customCSSEnabled) {
    customCss.enable();
    log.info("Integration enabled: Custom CSS");
  } else if (!newState.appearance.customCSSEnabled && oldState.appearance.customCSSEnabled) {
    customCss.disable();
    log.info("Integration disabled: Custom CSS");
  }
  if (oldState.appearance.trayIconStyle !== newState.appearance.trayIconStyle) setTrayIcon();
  if (
    mainWindow &&
    (newState.appearance.compactMode !== oldState.appearance.compactMode || newState.appearance.smallDisplayMode !== oldState.appearance.smallDisplayMode)
  ) {
    const small = newState.appearance.smallDisplayMode;
    const wasCompact = oldState.appearance.compactMode && !oldState.appearance.smallDisplayMode;
    if (newState.appearance.compactMode && !small) {
      preCompactBounds = mainWindow.getNormalBounds();
      mainWindow.setAlwaysOnTop(true, "floating");
      mainWindow.setMinimumSize(390, 145);
      mainWindow.setSize(430, 165, true);
    } else {
      mainWindow.setAlwaysOnTop(false);
      const area = screen.getDisplayMatching(mainWindow.getBounds()).workArea;
      mainWindow.setMinimumSize(Math.min(small ? 320 : 720, area.width), Math.min(small ? 300 : 500, area.height));
      if (wasCompact && preCompactBounds) mainWindow.setBounds(getVisibleWindowBounds(preCompactBounds), true);
    }
    scheduleYTMViewBoundsUpdate();
  }

  // Playback
  if (newState.playback.ratioVolume) {
    ratioVolume.provide(ytmView);
  }
  if (newState.playback.ratioVolume && !oldState.playback.ratioVolume) {
    ratioVolume.enable();
    log.info("Integration enabled: Ratio volume");
  } else if (!newState.playback.ratioVolume && oldState.playback.ratioVolume) {
    ratioVolume.disable();
    log.info("Integration disabled: Ratio volume");
  }

  // Integrations
  if (newState.integrations.companionServerEnabled) {
    companionServer.provide(store, memoryStore, ytmView);
  }
  if (newState.integrations.companionServerEnabled && !oldState.integrations.companionServerEnabled) {
    companionServer.enable();
    log.info("Integration enabled: Companion server");
  } else if (!newState.integrations.companionServerEnabled && oldState.integrations.companionServerEnabled) {
    companionServer.disable();
    log.info("Integration disabled: Companion server");

    memoryStore.set("companionServerAuthWindowEnabled", false);
  }

  if (
    newState.integrations.companionServerEnabled &&
    oldState.integrations.companionServerEnabled &&
    newState.integrations.companionServerCORSWildcardEnabled !== oldState.integrations.companionServerCORSWildcardEnabled
  ) {
    await companionServer.disable();
    if (store.get("integrations.companionServerEnabled")) await companionServer.enable();
  }

  if (newState.integrations.discordPresenceEnabled) {
    discordPresence.provide(memoryStore, newState.integrations.discordShowPlaybackButton ?? true, newState.integrations.discordActivityDisplay ?? 1);
  }
  if (newState.integrations.discordPresenceEnabled && !oldState.integrations.discordPresenceEnabled) {
    discordPresence.enable();
    log.info("Integration enabled: Discord presence");
  } else if (!newState.integrations.discordPresenceEnabled && oldState.integrations.discordPresenceEnabled) {
    discordPresence.disable();
    log.info("Integration disabled: Discord presence");
  }

  if (anyShortcutChanged(newState, oldState)) registerShortcuts();
});
log.info("Created electron store");
enhancements.provide(store, () => ytmView);

if (store.get("general").disableHardwareAcceleration) {
  app.disableHardwareAcceleration();
}

if (store.get("playback").enableSpeakerFill) {
  app.commandLine.appendSwitch("try-supported-channel-layouts");
}

function saveState() {
  // An ad has its own timeline. Preserve the last saved music position.
  if (playerStateStore.getState().adPlaying) return;
  const currentState = store.get("state");
  const nextState = {
    ...currentState,
    lastUrl,
    lastVideoId,
    lastPlaylistId,
    lastVideoProgress: playerStateStore.getState().videoProgress
  };
  if (
    currentState.lastUrl === nextState.lastUrl &&
    currentState.lastVideoId === nextState.lastVideoId &&
    currentState.lastPlaylistId === nextState.lastPlaylistId &&
    currentState.lastVideoProgress === nextState.lastVideoProgress
  )
    return;

  store.set("state", nextState);
}

// Automatic background state saving every 5 minutes
stateSaverInterval = setInterval(
  () => {
    saveState();
  },
  5 * 60 * 1000
);

function setupTaskbarFeatures() {
  const taskbarIcons =
    process.platform === "win32"
      ? {
          previous: nativeImage.createFromPath(getControlsIconPath("play-previous-button.png")),
          play: nativeImage.createFromPath(getControlsIconPath("play-button.png")),
          pause: nativeImage.createFromPath(getControlsIconPath("pause-button.png")),
          next: nativeImage.createFromPath(getControlsIconPath("play-next-button.png"))
        }
      : null;
  let lastThumbarState = "";

  // Setup Taskbar Icons
  if (mainWindow && mainWindow.isVisible() && taskbarIcons) {
    mainWindow.setThumbarButtons([
      {
        tooltip: "Previous",
        icon: taskbarIcons.previous,
        flags: ["disabled"],
        click() {
          if (ytmView) {
            ytmView.webContents.send("remoteControl:execute", "previous");
          }
        }
      },
      {
        tooltip: "Play/Pause",
        icon: taskbarIcons.play,
        flags: ["disabled"],
        click() {
          if (ytmView) {
            ytmView.webContents.send("remoteControl:execute", "playPause");
          }
        }
      },
      {
        tooltip: "Next",
        icon: taskbarIcons.next,
        flags: ["disabled"],
        click() {
          if (ytmView) {
            ytmView.webContents.send("remoteControl:execute", "next");
          }
        }
      }
    ]);
  }
  playerStateStore.addEventListener((state: PlayerState) => {
    const hasVideo = !!state.videoDetails;
    const isPlaying = state.trackState === VideoState.Playing;

    if (taskbarIcons) {
      const taskbarFlags = [];
      if (!hasVideo) {
        taskbarFlags.push("disabled");
      }

      const thumbarState = `${hasVideo}:${isPlaying}`;
      if (mainWindow && mainWindow.isVisible() && thumbarState !== lastThumbarState) {
        lastThumbarState = thumbarState;
        mainWindow.setThumbarButtons([
          {
            tooltip: "Previous",
            icon: taskbarIcons.previous,
            flags: taskbarFlags,
            click() {
              if (ytmView) {
                ytmView.webContents.send("remoteControl:execute", "previous");
              }
            }
          },
          {
            tooltip: "Play/Pause",
            icon: isPlaying ? taskbarIcons.pause : taskbarIcons.play,
            flags: taskbarFlags,
            click() {
              if (ytmView) {
                ytmView.webContents.send("remoteControl:execute", "playPause");
              }
            }
          },
          {
            tooltip: "Next",
            icon: taskbarIcons.next,
            flags: taskbarFlags,
            click() {
              if (ytmView) {
                ytmView.webContents.send("remoteControl:execute", "next");
              }
            }
          }
        ]);
      }
    }

    if (mainWindow && store.get("playback.progressInTaskbar")) {
      mainWindow.setProgressBar(hasVideo ? state.videoProgress / state.videoDetails.durationSeconds : -1, {
        mode: isPlaying ? "normal" : "paused"
      });
    }
  });

  store.onDidChange("playback", (newValue, oldValue) => {
    if (mainWindow && newValue.progressInTaskbar !== oldValue.progressInTaskbar && !newValue.progressInTaskbar) {
      mainWindow.setProgressBar(-1);
    }
  });
}

function trayIconFileName(style: TrayIconStyle) {
  if (process.platform === "win32") return "ytmd.ico";
  if (process.platform === "darwin") return "trayTemplate.png";

  let color: "white" | "black";
  if (style === TrayIconStyle.White) {
    color = "white";
  } else if (style === TrayIconStyle.Black) {
    color = "black";
  } else {
    color = nativeTheme.shouldUseDarkColors ? "white" : "black";
  }
  return `ytmd_${color}.png`;
}

function getTrayIconPath() {
  const style = store.get("appearance").trayIconStyle;
  const iconsDir = process.env.NODE_ENV === "development" ? path.join(app.getAppPath(), "src/assets/icons") : process.resourcesPath;
  return path.join(iconsDir, trayIconFileName(style));
}

function setTrayIcon() {
  tray.setImage(getTrayIconPath());
}

// Shortcut registration
function registerShortcuts() {
  const shortcuts = store.get("shortcuts");
  // Preserve registration order: the first successful binding owns a shared key.
  const bindings = [
    ["playPause", "shortcutsPlayPauseRegisterFailed", "playPause"],
    ["next", "shortcutsNextRegisterFailed", "next"],
    ["previous", "shortcutsPreviousRegisterFailed", "previous"],
    ["thumbsUp", "shortcutsThumbsUpRegisterFailed", "toggleLike"],
    ["thumbsDown", "shortcutsThumbsDownRegisterFailed", "toggleDislike"],
    ["volumeUp", "shortcutsVolumeUpRegisterFailed", "volumeUp"],
    ["volumeDown", "shortcutsVolumeDownRegisterFailed", "volumeDown"],
    ["shuffle", "shortcutsShuffleRegisterFailed", "shuffle"],
    ["navigateBack", "shortcutsNavigateBackRegisterFailed", "navigateBack"],
    ["navigateForward", "shortcutsNavigateForwardRegisterFailed", "navigateForward"]
  ] as const;

  globalShortcut.unregisterAll();
  const claimed = new Set<string>();
  for (const [name, failureKey, command] of bindings) {
    const accelerator = shortcuts[name];
    let registered = false;
    if (accelerator && !claimed.has(accelerator)) {
      try {
        registered = globalShortcut.register(accelerator, () => {
          // The renderer can be replaced or redirected to a sign-in page between keystrokes.
          const contents = ytmView?.webContents;
          if (!contents || contents.isDestroyed() || !isMusicPage(contents.getURL())) return;
          if (command === "navigateBack") {
            if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
          } else if (command === "navigateForward") {
            if (contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward();
          } else {
            contents.send("remoteControl:execute", command);
          }
        });
        if (registered) claimed.add(accelerator);
      } catch {
        // Electron throws for malformed accelerators and returns false for unavailable ones.
      }
    }
    memoryStore.set(failureKey, Boolean(accelerator) && !registered);
    if (accelerator) log.info(`${registered ? "Registered" : "Failed to register"} shortcut: ${name}`);
  }
}

// Functions which call to mainWindow renderer
function sendMainWindowStateIpc() {
  if (mainWindow !== null) {
    mainWindow.webContents.send("mainWindow:stateChanged", {
      minimized: mainWindow.isMinimized(),
      maximized: mainWindow.isMaximized(),
      fullscreen: mainWindow.isFullScreen()
    });
  }
}

// Functions with call to ytmView renderer
function ytmViewNavigated() {
  if (ytmView !== null) {
    const url = ytmView.webContents.getURL();
    if (url.startsWith("https://music.youtube.com/")) {
      lastUrl = url;
      ytmView.webContents.send("ytmView:navigationStateChanged", {
        canGoBack: ytmView.webContents.navigationHistory.canGoBack(),
        canGoForward: ytmView.webContents.navigationHistory.canGoForward()
      });
    }
  }
}

// Functions which call to settingsWindow renderer
function sendSettingsWindowStateIpc() {
  if (settingsWindow !== null) {
    settingsWindow.webContents.send("settingsWindow:stateChanged", {
      minimized: settingsWindow.isMinimized(),
      maximized: settingsWindow.isMaximized()
    });
  }
}

// The music view is absent while it is being recreated and after the crash-loop guard gives up.
function sendRemoteCommand(command: string, value?: unknown): void {
  if (!ytmView || ytmView.webContents.isDestroyed()) return;
  ytmView.webContents.send("remoteControl:execute", command, value);
}

function senderIs(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent, owner: BrowserWindow | WebContentsView | null): boolean {
  if (!owner || owner.webContents.isDestroyed() || event.sender !== owner.webContents) return false;
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame) return false;
  return owner !== ytmView || isMusicPage(frame.url);
}

function openExternalFromYtmView(input: string) {
  const url = externalMusicLink(input);
  if (url) void shell.openExternal(url).catch(() => log.warn("Could not open external link"));
}

function loadMusicPage(input: string): void {
  const contents = ytmView?.webContents;
  const target = musicNavigation(input);
  if (!contents || contents.isDestroyed() || !target) return;
  // did-fail-load reports the failure to the UI. A rejected navigation can also
  // include the full URL, so never propagate the raw error to the crash handler.
  void contents.loadURL(target.href).catch(error => {
    if (contents === ytmView?.webContents && error?.errno !== -3) log.warn("Could not load YouTube Music");
  });
}

function clearMusicLoadTimeout(): void {
  if (ytmViewLoadTimeout) clearTimeout(ytmViewLoadTimeout);
  ytmViewLoadTimeout = null;
}

const createOrShowSettingsWindow = (): void => {
  if (mainWindow === null) {
    return;
  }

  if (settingsWindow !== null) {
    showAuxiliaryWindow(settingsWindow);
    return;
  }

  const mainWindowBounds = mainWindow.getBounds();
  const { workArea } = screen.getDisplayMatching(mainWindowBounds);

  // Create the browser window.
  settingsWindow = new BrowserWindow({
    ...settingsWindowPlacement(mainWindowBounds, workArea),
    minimizable: true,
    maximizable: true,
    resizable: true,
    frame: false,
    show: false,
    icon: getIconPath("ytmd.png"),
    parent: mainWindow,
    modal: !isDarwin,
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: "#000000",
      symbolColor: "#BBBBBB",
      height: 36
    },
    webPreferences: {
      ...isolatedRendererPreferences,
      preload: path.join(__dirname, `../renderer/windows/settings/preload.cjs`),
      devTools: store.get("developer.enableDevTools")
    }
  });

  // Attach events to settings window
  settingsWindow.on("maximize", sendSettingsWindowStateIpc);
  settingsWindow.on("unmaximize", sendSettingsWindowStateIpc);
  settingsWindow.on("minimize", sendSettingsWindowStateIpc);
  settingsWindow.on("restore", sendSettingsWindowStateIpc);

  settingsWindow.once("closed", () => {
    settingsWindow = null;
  });

  settingsWindow.webContents.setWindowOpenHandler(() => {
    return {
      action: "deny"
    };
  });

  settingsWindow.webContents.on("will-navigate", event => {
    if (
      !app.isPackaged &&
      ALL_WINDOWS_VITE_DEV_SERVER_URL &&
      URL.canParse(event.url) &&
      new URL(event.url).origin === new URL(ALL_WINDOWS_VITE_DEV_SERVER_URL).origin
    )
      return;

    event.preventDefault();
  });

  settingsWindow.on("ready-to-show", () => {
    settingsWindow.show();
    // Open the DevTools.
    if (store.get("developer.enableDevTools")) {
      settingsWindow.webContents.openDevTools({
        mode: "detach"
      });
    }
  });
  // X11 can finish loading without emitting a first-paint ready-to-show event.
  const window = settingsWindow;
  window.webContents.once("did-finish-load", () => {
    if (!window.isDestroyed() && !window.isVisible()) showAuxiliaryWindow(window);
  });

  // and load the index.html of the app.
  if (ALL_WINDOWS_VITE_DEV_SERVER_URL) settingsWindow.loadURL(ALL_WINDOWS_VITE_DEV_SERVER_URL + "/windows/settings/index.html");
  else settingsWindow.loadFile(path.join(__dirname, `../renderer/windows/settings/index.html`));
};

const createYTMView = (): void => {
  ytmViewAttached = false;
  memoryStore.set("ytmViewUnresponsive", false);
  memoryStore.set("ytmViewLoadTimedout", false);
  memoryStore.set("ytmViewLoadingError", false);
  memoryStore.set("ytmViewLoading", true);
  memoryStore.set("ytmViewLoadingStatus", "Initializing...");

  const view = new WebContentsView({
    webPreferences: {
      ...isolatedRendererPreferences,
      // Keep the media pipeline at full scheduling priority when the window is
      // minimized or hidden so background playback does not underrun.
      backgroundThrottling: false,
      partition: app.isPackaged ? "persist:ytmview" : "persist:ytmview-dev",
      preload: path.join(__dirname, `../renderer/windows/ytmview/preload.cjs`),
      autoplayPolicy: store.get("playback.continueWhereYouLeftOffPaused") ? "document-user-activation-required" : "no-user-gesture-required"
    }
  });
  ytmView = view;
  ytmView.setBackgroundColor("#0b0b10");
  const zoom = store.get("appearance.zoom");
  if (zoom) ytmView.webContents.setZoomFactor(zoom / 100);
  companionServer.provide(store, memoryStore, ytmView);
  customCss.provide(store, ytmView);
  ratioVolume.provide(ytmView);

  // Attach events to ytm view
  ytmView.webContents.on("will-navigate", event => {
    if (!musicNavigation(event.url)) {
      event.preventDefault();
      openExternalFromYtmView(event.url);
    }
  });
  ytmView.webContents.on("will-redirect", event => {
    const url = musicNavigation(event.url);
    if (!url) {
      event.preventDefault();
      return;
    }

    if (event.isMainFrame && ["www.youtube.com", "youtube.com"].includes(url.hostname) && ["/premium", "/musicpremium"].includes(url.pathname)) {
      // Avoid competing with the original redirect in premium-only regions.
      event.preventDefault();
      loadMusicPage(
        "https://accounts.google.com/ServiceLogin?ltmpl=music&service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2Fsignin%3Faction_handle_signin%3Dtrue%26app%3Ddesktop%26next%3Dhttps%253A%252F%252Fmusic.youtube.com%252F"
      );
    }
  });
  ytmView.webContents.on("did-navigate", () => {
    if (view !== ytmView) return;
    // A new document cannot send the previous player's ad-end event.
    resetAdPlayback();
    ytmViewNavigated();
  });
  ytmView.webContents.on("did-navigate-in-page", ytmViewNavigated);
  ytmView.webContents.on("enter-html-full-screen", () => {
    if (mainWindow) {
      mainWindow.setFullScreen(true);
    }
  });
  ytmView.webContents.on("leave-html-full-screen", () => {
    if (mainWindow) {
      mainWindow.setFullScreen(false);
    }
  });
  ytmView.webContents.on("before-input-event", handleMainWindowInput);
  ytmView.webContents.on("render-process-gone", (_event, details) => {
    if (view !== ytmView || applicationQuitting || !mainWindow || mainWindow.isDestroyed()) return;
    log.warn("Music renderer stopped", details.reason, details.exitCode);
    const now = Date.now();
    ytmRecentCrashes = [...ytmRecentCrashes.filter(time => now - time < 60_000), now];
    saveState();
    disposeYTMView();
    if (ytmRecentCrashes.length > 2) {
      memoryStore.set("ytmViewLoadingError", true);
      memoryStore.set("ytmViewLoadingStatus", "The music renderer stopped repeatedly. Try reloading the player. Your sign-in and settings are kept.");
      return;
    }
    ytmRecoveryTimer = setTimeout(() => {
      ytmRecoveryTimer = null;
      if (!applicationQuitting && mainWindow && !mainWindow.isDestroyed() && !ytmView) createYTMView();
    }, 750);
  });
  ytmView.webContents.on("page-title-updated", (_event, title) => {
    if (mainWindow) {
      mainWindow.setTitle(`${title} | YTM Desktop`);
    }
  });
  ytmView.webContents.on("context-menu", (_event, params) => {
    if (store.get("developer.enableDevTools")) {
      Menu.buildFromTemplate([
        {
          label: "YouTube Music Desktop",
          type: "normal",
          enabled: false
        },
        {
          type: "separator"
        },
        {
          label: "Open Developer Tools",
          type: "normal",
          click: () => {
            if (ytmView) {
              ytmView.webContents.openDevTools({
                mode: "detach"
              });
            }
          }
        }
      ]).popup({
        window: mainWindow,
        x: params.x,
        y: params.y,
        sourceType: params.menuSourceType
      });
    }
  });
  ytmView.webContents.on("will-prevent-unload", event => {
    if (mainWindow) {
      if (!applicationQuitting) {
        if (view === ytmView && isMusicPage(view.webContents.getURL())) {
          const choice = dialog.showMessageBoxSync(mainWindow, {
            type: "question",
            buttons: ["Leave", "Stay"],
            title: "Navigation",
            message: "YouTube Music is preventing navigation. Do you want to leave or stay?",
            defaultId: 0,
            cancelId: 1
          });

          if (choice !== 0) {
            return;
          }
        }
      }
    }

    event.preventDefault();
  });
  ytmView.webContents.on("unresponsive", () => {
    memoryStore.set("ytmViewUnresponsive", true);
  });
  ytmView.webContents.on("responsive", () => {
    memoryStore.set("ytmViewUnresponsive", false);
  });

  ytmView.webContents.setWindowOpenHandler(details => {
    openExternalFromYtmView(details.url);

    return {
      action: "deny"
    };
  });

  // Loading status event handlers
  ytmView.webContents.on("dom-ready", () => {
    if (view === ytmView) showYTMView();
  });
  ytmView.webContents.once("dom-ready", () => log.info("Music renderer loaded"));

  ytmView.webContents.on("did-start-loading", () => {
    memoryStore.set("ytmViewLoadingStatus", "Loading YouTube Music...");
  });

  ytmView.webContents.on("did-stop-loading", () => {
    if (!memoryStore.get("ytmViewLoadingError")) {
      memoryStore.set("ytmViewLoadingStatus", "Loaded YouTube Music");
    }
  });

  ytmView.webContents.on("did-fail-load", (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
    // ERR_ABORTED is normal when a newer navigation replaces a pending one.
    if (view !== ytmView || !isMainFrame || errorCode === -3) return;
    clearMusicLoadTimeout();
    memoryStore.set("ytmViewLoadingError", true);
    memoryStore.set("ytmViewLoadingStatus", `Failed to load YouTube Music: ${errorDescription} (${errorCode})`);
  });

  memoryStore.set("ytmViewLoadingStatus", "Initialized");

  ytmViewLoadTimeout = setTimeout(() => {
    if (view !== ytmView) return;
    ytmViewLoadTimeout = null;
    memoryStore.set("ytmViewLoadTimedout", true);
  }, 30 * 1000);
  const savedUrl = store.get("state.lastUrl");
  if (store.get("playback.continueWhereYouLeftOff") && isMusicPage(savedUrl)) {
    loadMusicPage(savedUrl);
  } else {
    lastUrl = "https://music.youtube.com/";
    store.set("state.lastUrl", lastUrl);
    loadMusicPage(lastUrl);
  }
};

function updateYTMViewBounds(): void {
  if (!mainWindow || !ytmView || mainWindow.isDestroyed()) return;

  const { width, height } = mainWindow.getContentBounds();
  const small = store.get("appearance.smallDisplayMode") === true;
  ytmView.setVisible(!small || smallDisplayBrowsing);
  const browsing = small && smallDisplayBrowsing;
  const titleBarHeight = (mainWindow.isFullScreen() ? 0 : 36) + (browsing ? SMALL_DISPLAY_SEARCH_HEIGHT : 0);
  ytmView.setBounds({
    x: 0,
    y: titleBarHeight,
    width,
    height: Math.max(0, height - titleBarHeight - (browsing ? SMALL_DISPLAY_TABS_HEIGHT : 0))
  });
}

function sendSmallDisplayPresentation(): void {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send("smallDisplay:presentation", {
    enabled: store.get("appearance.smallDisplayMode") === true,
    browsing: smallDisplayBrowsing,
    theme: store.get("appearance.themePreset") ?? 0
  });
  scheduleYTMViewBoundsUpdate();
}

function currentSmallDisplayPlayer() {
  return smallDisplaySnapshot(playerStateStore.getState(), store.get("playback.autoSkipAds"), adMute.active);
}

function publishSmallDisplayState(force = false): void {
  if (!store.get("appearance.smallDisplayMode") || !mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  const snapshot = currentSmallDisplayPlayer();
  snapshot.progress = Math.floor(snapshot.progress);
  const key = JSON.stringify(snapshot);
  if (!force && key === lastSmallDisplayState) return;
  lastSmallDisplayState = key;
  mainWindow.webContents.send("smallDisplay:state", snapshot);
}

function showYTMView(): void {
  if (!mainWindow || !ytmView || mainWindow.isDestroyed() || ytmView.webContents.isDestroyed()) return;

  memoryStore.set("ytmViewLoading", false);
  clearMusicLoadTimeout();
  if (memoryStore.get("ytmViewLoadTimedout")) memoryStore.set("ytmViewLoadTimedout", false);
  if (!ytmViewAttached) {
    mainWindow.contentView.addChildView(ytmView);
    ytmViewAttached = true;
  }
  updateYTMViewBounds();
}

function scheduleYTMViewBoundsUpdate(): void {
  if (ytmViewBoundsUpdateScheduled) return;

  ytmViewBoundsUpdateScheduled = true;
  setImmediate(() => {
    ytmViewBoundsUpdateScheduled = false;
    updateYTMViewBounds();
  });
}

function resetAdPlayback(): void {
  adMute.reset();
  playerStateStore.clearAd();
}

function disposeYTMView(): void {
  clearMusicLoadTimeout();
  if (ytmRecoveryTimer) {
    clearTimeout(ytmRecoveryTimer);
    ytmRecoveryTimer = null;
  }
  if (!ytmView) return;

  const view = ytmView;
  ytmView = null;
  resetAdPlayback();
  if (ytmViewAttached && mainWindow && !mainWindow.isDestroyed()) mainWindow.contentView.removeChildView(view);
  ytmViewAttached = false;
  if (!view.webContents.isDestroyed()) view.webContents.close();
}

function getVisibleWindowBounds(bounds: Electron.Rectangle | null): Electron.Rectangle {
  return visibleWindowBounds(
    bounds,
    [screen.getPrimaryDisplay().workArea, ...screen.getAllDisplays().map(display => display.workArea)],
    store.get("appearance.smallDisplayMode") ? { width: 320, height: 300 } : undefined
  );
}

function handleMainWindowInput(event: Electron.Event, input: Electron.Input): void {
  if (!mainWindow || mainWindow.isDestroyed() || input.type !== "keyDown" || input.isAutoRepeat) return;
  if (isCloseWindowShortcut(input, isDarwin)) {
    event.preventDefault();
    mainWindow.close();
  } else if (input.key === "F11") {
    event.preventDefault();
    mainWindow.setFullScreen(!mainWindow.isFullScreen());
  } else if (input.key === "Escape" && store.get("appearance.smallDisplayMode") && mainWindow.isFullScreen()) {
    event.preventDefault();
    mainWindow.setFullScreen(false);
  }
}

const createMainWindow = (): void => {
  desktopRendererReported = false;
  smallDisplayQueueOpen = false;
  // Create the browser window.
  const windowBounds = getVisibleWindowBounds(store.get("state").windowBounds);
  mainWindow = new BrowserWindow({
    ...windowBounds,
    minWidth: Math.min(store.get("appearance.smallDisplayMode") ? 320 : 720, windowBounds.width),
    minHeight: Math.min(store.get("appearance.smallDisplayMode") ? 300 : 500, windowBounds.height),
    frame: false,
    backgroundColor: "#0b0b10",
    show: false,
    icon: getIconPath("ytmd.png"),
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: "#000000",
      symbolColor: "#BBBBBB",
      height: 36
    },
    webPreferences: {
      ...isolatedRendererPreferences,
      preload: path.join(__dirname, `../renderer/windows/main/preload.cjs`),
      devTools: store.get("developer.enableDevTools")
    }
  });
  const windowMaximized = store.get("state").windowMaximized;
  // Even though bounds are set when creating the main window we set the bounds again to fix scaling issues. This is classified as an upstream chromium bug.
  if (windowBounds) {
    mainWindow.setBounds(windowBounds);
  }
  if (windowMaximized) {
    mainWindow.maximize();
  }

  // Attach events to main window
  mainWindow.on("resize", scheduleYTMViewBoundsUpdate);

  mainWindow.on("enter-full-screen", () => {
    scheduleYTMViewBoundsUpdate();
    sendMainWindowStateIpc();
  });
  mainWindow.on("leave-full-screen", () => {
    scheduleYTMViewBoundsUpdate();
    sendMainWindowStateIpc();
  });
  mainWindow.on("maximize", sendMainWindowStateIpc);
  mainWindow.on("unmaximize", sendMainWindowStateIpc);
  mainWindow.on("minimize", sendMainWindowStateIpc);
  mainWindow.on("restore", sendMainWindowStateIpc);
  mainWindow.on("close", event => {
    if (!applicationQuitting) {
      const action = getMainWindowCloseAction();
      if (action !== CloseAction.Quit) event.preventDefault();
      if (action === CloseAction.MinimizeToTray) mainWindow.hide();
      if (action === CloseAction.Quit) {
        event.preventDefault();
        app.quit();
      }
    }

    store.set("state.windowBounds", mainWindow.getNormalBounds());
    store.set("state.windowMaximized", mainWindow.isMaximized());
  });

  mainWindow.once("closed", () => {
    mainWindow = null;
    disposeYTMView();
  });

  mainWindow.webContents.setWindowOpenHandler(() => {
    return {
      action: "deny"
    };
  });

  mainWindow.webContents.on("will-navigate", event => {
    if (
      !app.isPackaged &&
      ALL_WINDOWS_VITE_DEV_SERVER_URL &&
      URL.canParse(event.url) &&
      new URL(event.url).origin === new URL(ALL_WINDOWS_VITE_DEV_SERVER_URL).origin
    )
      return;

    event.preventDefault();
  });

  mainWindow.webContents.on("before-input-event", handleMainWindowInput);
  const startupWindow = mainWindow;
  let startupErrorShown = false;
  let startupPresented = false;
  const startupTimeout = setTimeout(() => showStartupFailure("Desktop page did not finish loading"), 15_000);
  startupWindow.once("closed", () => clearTimeout(startupTimeout));
  function showStartupFailure(reason: string): void {
    if (applicationQuitting || startupErrorShown || startupWindow.isDestroyed()) return;
    startupErrorShown = true;
    clearTimeout(startupTimeout);
    log.error("Desktop interface failed", reason);
    void dialog
      .showMessageBox(startupWindow, {
        type: "error",
        title: "YTM Desktop couldn’t open",
        message: "The desktop interface stopped responding.",
        detail: "Try restarting YTM Desktop. Your account and settings have not been reset.",
        buttons: ["Restart", "Quit"],
        defaultId: 0,
        cancelId: 1
      })
      .then(({ response }) => {
        if (applicationQuitting) return;
        if (response === 0) app.relaunch();
        app.quit();
      });
  }
  mainWindow.webContents.on("render-process-gone", (_event, details) => showStartupFailure(`${details.reason} (${details.exitCode})`));
  function presentMainWindow(): void {
    if (startupPresented || startupErrorShown || startupWindow.isDestroyed()) return;
    startupPresented = true;
    if (store.get("appearance.compactMode") && !store.get("appearance.smallDisplayMode")) {
      preCompactBounds = mainWindow.getNormalBounds();
      mainWindow.setAlwaysOnTop(true, "floating");
      mainWindow.setMinimumSize(390, 145);
      mainWindow.setSize(430, 165);
    }
    if (store.get("general.startMinimized")) {
      mainWindow.minimize();
    } else {
      mainWindow.show();
    }
    // Open the DevTools.
    if (store.get("developer.enableDevTools")) {
      mainWindow.webContents.openDevTools({
        mode: "detach"
      });
    }
  }
  mainWindow.once("ready-to-show", presentMainWindow);
  mainWindow.webContents.on("did-finish-load", () => {
    clearTimeout(startupTimeout);
    sendSmallDisplayPresentation();
    publishSmallDisplayState(true);
    presentMainWindow();
  });

  // and load the index.html of the app.
  const load = ALL_WINDOWS_VITE_DEV_SERVER_URL
    ? mainWindow.loadURL(ALL_WINDOWS_VITE_DEV_SERVER_URL + "/windows/main/index.html")
    : mainWindow.loadFile(path.join(__dirname, `../renderer/windows/main/index.html`));
  void load.catch(error => showStartupFailure(String(error)));
};

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.on("ready", async () => {
  playerStateStore.addEventListener(state => {
    publishSmallDisplayState();
    if (!smallDisplayQueueOpen || previousTouchQueue === state.queue || !mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isCrashed()) return;
    previousTouchQueue = state.queue;
    const page = smallDisplayQueue(state, touchQueuePage);
    touchQueuePage = page.start;
    mainWindow.webContents.send("smallDisplay:queue", page);
  });
  ipcMain.on("smallDisplay:watchQueue", (event, open, requestedIndex?: number) => {
    if (!senderIs(event, mainWindow) || typeof open !== "boolean") return;
    if (requestedIndex !== undefined && (!Number.isSafeInteger(requestedIndex) || requestedIndex < 0)) return;
    smallDisplayQueueOpen = open && store.get("appearance.smallDisplayMode") === true;
    if (!smallDisplayQueueOpen) {
      previousTouchQueue = undefined;
      touchQueuePage = undefined;
      return;
    }
    const state = playerStateStore.getState();
    previousTouchQueue = state.queue;
    const page = smallDisplayQueue(state, requestedIndex);
    touchQueuePage = page.start;
    event.sender.send("smallDisplay:queue", page);
  });
  ipcMain.on("smallDisplay:playQueueItem", (event, index, id) => {
    if (!senderIs(event, mainWindow) || !smallDisplayQueueOpen || !ytmView || ytmView.webContents.isDestroyed()) return;
    if (!Number.isSafeInteger(index) || index < 0 || typeof id !== "string") return;
    const state = playerStateStore.getState();
    const queue = state.queue;
    if (!queue || state.adPlaying) return;
    const item = index < queue.items.length ? queue.items[index] : queue.automixItems[index - queue.items.length];
    if (item?.videoId !== id) return;
    ytmView.webContents.send("remoteControl:execute", "playQueueIndex", { index, id });
  });
  ipcMain.handle("smallDisplay:getPresentation", event => {
    if (!senderIs(event, mainWindow)) return null;
    return { enabled: store.get("appearance.smallDisplayMode") === true, browsing: smallDisplayBrowsing, theme: store.get("appearance.themePreset") ?? 0 };
  });
  ipcMain.handle("smallDisplay:getState", event => {
    if (!senderIs(event, mainWindow)) return null;
    return currentSmallDisplayPlayer();
  });
  ipcMain.on("smallDisplay:setMode", (event, enabled) => {
    if (!senderIs(event, mainWindow) || typeof enabled !== "boolean") return;
    const appearance = store.get("appearance");
    store.set("appearance", { ...appearance, smallDisplayMode: enabled, compactMode: enabled ? false : appearance.compactMode });
  });
  ipcMain.on("smallDisplay:browse", (event, browsing) => {
    if (!senderIs(event, mainWindow) || !store.get("appearance.smallDisplayMode") || typeof browsing !== "boolean") return;
    smallDisplayBrowsing = browsing;
    sendSmallDisplayPresentation();
    if (!browsing) publishSmallDisplayState(true);
  });
  ipcMain.on("smallDisplay:browsePage", (event, page: unknown) => {
    if (!senderIs(event, mainWindow) || !smallDisplayBrowsing || !ytmView || ytmView.webContents.isDestroyed()) return;
    const browseId = smallDisplayBrowseEndpoint(page);
    if (browseId) ytmView.webContents.send("remoteControl:execute", "navigate", { browseEndpoint: { browseId } });
  });
  ipcMain.on("smallDisplay:search", (event, query: unknown) => {
    if (!senderIs(event, mainWindow) || !smallDisplayBrowsing || !ytmView || ytmView.webContents.isDestroyed()) return;
    const endpoint = smallDisplaySearchEndpoint(query);
    if (endpoint) ytmView.webContents.send("remoteControl:execute", "navigate", endpoint);
  });
  ipcMain.on("smallDisplay:back", event => {
    if (!senderIs(event, mainWindow) || !smallDisplayBrowsing || !ytmView || ytmView.webContents.isDestroyed()) return;
    const history = ytmView.webContents.navigationHistory;
    if (history.canGoBack()) history.goBack();
  });
  ipcMain.on("smallDisplay:fullscreen", event => {
    if (!senderIs(event, mainWindow)) return;
    mainWindow.setFullScreen(!mainWindow.isFullScreen());
  });
  ipcMain.on("smallDisplay:chooseDisplay", event => {
    if (!senderIs(event, mainWindow) || !store.get("appearance.smallDisplayMode")) return;
    const currentId = screen.getDisplayMatching(mainWindow.getBounds()).id;
    Menu.buildFromTemplate(
      screen.getAllDisplays().map((display, index) => ({
        label: `${display.label || `Display ${index + 1}`} — ${display.size.width} × ${display.size.height}`,
        type: "radio" as const,
        checked: currentId === display.id,
        click: () => {
          if (!mainWindow || mainWindow.isDestroyed()) return;
          const connected = screen.getAllDisplays().find(item => item.id === display.id);
          if (!connected) return;
          if (mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
          if (mainWindow.isMaximized()) mainWindow.unmaximize();
          mainWindow.setBounds(connected.workArea);
          mainWindow.show();
          mainWindow.focus();
          scheduleYTMViewBoundsUpdate();
        }
      }))
    ).popup({ window: mainWindow });
  });
  ipcMain.on("smallDisplay:command", (event, command, value) => {
    if (!senderIs(event, mainWindow) || !store.get("appearance.smallDisplayMode") || !ytmView || ytmView.webContents.isDestroyed()) return;
    const state = playerStateStore.getState();
    if (!validSmallDisplayCommand(command, value, state.videoDetails?.durationSeconds ?? 0)) return;
    if (command === "seekTo" && (state.videoDetails?.isLive || state.adPlaying)) return;
    ytmView.webContents.send("remoteControl:execute", command, value);
  });
  log.info("Application ready");

  // First run checks
  const firstRunPath = path.join(app.getPath("userData"), ".first-run");
  try {
    await fs.access(firstRunPath, fs.constants.F_OK);
  } catch {
    // This is the first run of the program
    const firstRunTouch = await fs.open(firstRunPath, "a");
    await firstRunTouch.close();

    const v1ConfigPath = path.join(app.getPath("userData"), "..", "youtube-music-desktop-app", "config.json");
    try {
      const v1Config = JSON.parse(await fs.readFile(v1ConfigPath, { encoding: "utf-8" }));
      const migrateDialog = await dialog.showMessageBox({
        type: "question",
        message: "Would you like to migrate your settings?",
        detail:
          "A configuration file for YouTube Music Desktop App v1 was found. Your settings can be migrated.\n\nWARNING: Not all settings will be migrated as they may no longer be available in v2.",
        buttons: ["No", "Migrate Settings"]
      });

      if (migrateDialog.response === 1) {
        if ("settings-companion-server" in v1Config) {
          store.set("integrations.companionServerEnabled", v1Config["settings-companion-server"]);
        }

        if ("settings-continue-where-left-of" in v1Config) {
          store.set("playback.continueWhereYouLeftOff", v1Config["settings-continue-where-left-of"]);
        }

        if ("settings-custom-css-page" in v1Config) {
          if (v1Config["settings-custom-css-page"]) {
            const v1CustomCSSPath = path.join(app.getPath("userData"), "..", "youtube-music-desktop-app", "custom", "css", "page.css");
            const copyPath = path.join(app.getPath("userData"), "custom_css.css");
            await fs.copyFile(v1CustomCSSPath, copyPath);

            store.set("appearance.customCSSPath", copyPath);
            store.set("appearance.customCSSEnabled", true);
          }
        }

        if ("settings-decibel-volume" in v1Config) {
          store.set("playback.ratioVolume", v1Config["settings-decibel-volume"]);
        }

        if ("settings-discord-rich-presence" in v1Config) {
          store.set("integrations.discordPresenceEnabled", v1Config["settings-discord-rich-presence"]);
        }

        if ("settings-page-zoom" in v1Config) {
          store.set("appearance.zoom", v1Config["settings-page-zoom"]);
        }

        if ("settings-keep-background" in v1Config) {
          store.set("general.hideToTrayOnClose", v1Config["settings-keep-background"]);
        }

        if ("settings-show-notifications" in v1Config) {
          store.set("general.showNotificationOnSongChange", v1Config["settings-show-notifications"]);
        }

        if ("settings-start-minimized" in v1Config) {
          store.set("general.startMinimized", v1Config["settings-start-minimized"]);
        }

        if ("settings-start-on-boot" in v1Config) {
          store.set("general.startOnBoot", v1Config["settings-start-on-boot"]);
        }

        if ("settings-surround-sound" in v1Config) {
          store.set("playback.enableSpeakerFill", v1Config["settings-surround-sound"]);
        }

        if ("settings-accelerators" in v1Config) {
          if ("media-play-pause" in v1Config["settings-accelerators"]) {
            if (v1Config["settings-accelerators"]["media-play-pause"].toLowerCase() !== "disabled") {
              store.set("shortcuts.playPause", v1Config["settings-accelerators"]["media-play-pause"]);
            }
          }

          if ("media-track-next" in v1Config["settings-accelerators"]) {
            if (v1Config["settings-accelerators"]["media-track-next"].toLowerCase() !== "disabled") {
              store.set("shortcuts.next", v1Config["settings-accelerators"]["media-track-next"]);
            }
          }

          if ("media-track-previous" in v1Config["settings-accelerators"]) {
            if (v1Config["settings-accelerators"]["media-track-previous"].toLowerCase() !== "disabled") {
              store.set("shortcuts.previous", v1Config["settings-accelerators"]["media-track-previous"]);
            }
          }

          if ("media-track-like" in v1Config["settings-accelerators"]) {
            if (v1Config["settings-accelerators"]["media-track-like"].toLowerCase() !== "disabled") {
              store.set("shortcuts.thumbsUp", v1Config["settings-accelerators"]["media-track-like"]);
            }
          }

          if ("media-track-dislike" in v1Config["settings-accelerators"]) {
            if (v1Config["settings-accelerators"]["media-track-dislike"].toLowerCase() !== "disabled") {
              store.set("shortcuts.thumbsDown", v1Config["settings-accelerators"]["media-track-dislike"]);
            }
          }

          if ("media-volume-up" in v1Config["settings-accelerators"]) {
            if (v1Config["settings-accelerators"]["media-volume-up"].toLowerCase() !== "disabled") {
              store.set("shortcuts.volumeUp", v1Config["settings-accelerators"]["media-volume-up"]);
            }
          }

          if ("media-volume-down" in v1Config["settings-accelerators"]) {
            if (v1Config["settings-accelerators"]["media-volume-down"].toLowerCase() !== "disabled") {
              store.set("shortcuts.volumeDown", v1Config["settings-accelerators"]["media-volume-down"]);
            }
          }
        }

        await dialog.showMessageBox({
          type: "info",
          message: "Settings migrated.",
          detail: "Your settings have been migrated."
        });
      }
    } catch {
      /* do nothing */
    }
  }

  if (!safeStorage.isEncryptionAvailable()) {
    memoryStore.set("safeStorageAvailable", false);
  } else {
    memoryStore.set("safeStorageAvailable", true);
  }

  // Handle main window ipc
  ipcMain.on("mainWindow:minimize", event => {
    if (mainWindow !== null) {
      if (!senderIs(event, mainWindow)) return;

      mainWindow.minimize();
    }
  });

  ipcMain.on("mainWindow:maximize", event => {
    if (mainWindow !== null) {
      if (!senderIs(event, mainWindow)) return;

      mainWindow.maximize();
    }
  });

  ipcMain.on("mainWindow:restore", event => {
    if (mainWindow !== null) {
      if (!senderIs(event, mainWindow)) return;

      mainWindow.restore();
    }
  });

  ipcMain.on("mainWindow:close", event => {
    if (mainWindow !== null) {
      if (!senderIs(event, mainWindow)) return;

      const action = getMainWindowCloseAction();
      if (action === CloseAction.MinimizeToTray) mainWindow.hide();
      if (action === CloseAction.Quit) app.quit();
    }
  });

  ipcMain.on("mainWindow:requestWindowState", event => {
    if (!senderIs(event, mainWindow)) return;
    if (!desktopRendererReported) {
      desktopRendererReported = true;
      log.info("Desktop interface ready");
    }
    sendMainWindowStateIpc();
  });

  // Handle settings window ipc
  ipcMain.on("settingsWindow:open", event => {
    if (!senderIs(event, mainWindow)) return;

    createOrShowSettingsWindow();
  });

  ipcMain.on("ytmView:openCurrentSongInBrowser", event => {
    if (!senderIs(event, mainWindow)) return;
    const videoId = playerStateStore.getState().videoDetails?.id;
    if (videoId) openExternalFromYtmView(`https://music.youtube.com/watch?v=${encodeURIComponent(videoId)}`);
  });

  ipcMain.on("settingsWindow:minimize", event => {
    if (settingsWindow !== null) {
      if (!senderIs(event, settingsWindow)) return;

      settingsWindow.minimize();
    }
  });

  ipcMain.on("settingsWindow:maximize", event => {
    if (settingsWindow !== null) {
      if (!senderIs(event, settingsWindow)) return;

      settingsWindow.maximize();
    }
  });

  ipcMain.on("settingsWindow:restore", event => {
    if (settingsWindow !== null) {
      if (!senderIs(event, settingsWindow)) return;

      settingsWindow.restore();
    }
  });

  ipcMain.on("settingsWindow:close", event => {
    if (settingsWindow !== null) {
      if (!senderIs(event, settingsWindow)) return;

      settingsWindow.close();
    }
  });

  ipcMain.on("settingsWindow:restartapplication", event => {
    if (!senderIs(event, settingsWindow)) return;

    app.relaunch();
    app.quit();
  });

  // Handle ytm view ipc
  ipcMain.on("ytmView:loaded", event => {
    if (ytmView !== null && mainWindow !== null) {
      if (!senderIs(event, ytmView)) return;

      showYTMView();
      if (store.get("developer.enableDevTools")) {
        ytmView.webContents.openDevTools({
          mode: "detach"
        });
      }

      // TODO: this is just a hack fix for ratio volume to run the enable script
      ratioVolume.ytmViewLoaded();
      // TODO: this is just a hack fix for custom css to update CSS when the view loads
      customCss.updateCSS();
    }
  });

  ipcMain.on("ytmView:videoProgressChanged", (event, progress) => {
    if (!senderIs(event, ytmView) || !Number.isFinite(progress) || progress < 0) return;

    playerStateStore.updateVideoProgress(progress);
  });

  ipcMain.on("ytmView:equalizerStatus", (event, status) => {
    if (!senderIs(event, ytmView) || !status || typeof status.message !== "string") return;
    if (!["off", "flat", "waiting", "active", "bypassed", "unavailable", "suspended"].includes(status.state)) return;
    memoryStore.set("equalizerStatus", {
      state: status.state,
      message: status.message.slice(0, 220),
      sampleRate: Number.isFinite(status.sampleRate) ? status.sampleRate : null,
      preampDb: Number.isFinite(status.preampDb) ? status.preampDb : null
    });
  });

  ipcMain.on("ytmView:videoStateChanged", (event, state) => {
    if (!senderIs(event, ytmView) || ![-1, 0, 1, 2, 3, 5].includes(state)) return;

    // ytm state mapping definitions
    // -1 -> Unstarted
    // 1 -> Playing
    // 2 -> Paused
    // 3 -> Buffering
    // 5 -> Video Cued

    // ytm state flow
    // Play Button Click
    //   -1 -> 5 -> -1 -> 3 -> 1
    // First Play Button Click (Only happens when the player is first loaded)
    //   -1 -> 3 -> 1
    // Previous/Next Song Click
    //   -1 -> 5 -> -1 -> 5 -> -1 -> 3 -> 1

    playerStateStore.updateVideoState(state);
  });

  // The payloads below are assembled inside the YouTube Music page. A shape this app does not
  // expect must be dropped rather than throw, since an uncaught error here ends the application.
  ipcMain.on("ytmView:videoDataChanged", (event, videoDetails, playlistId, album, likeStatus, hasFullMetadata) => {
    if (!senderIs(event, ytmView) || typeof videoDetails?.videoId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(videoDetails.videoId)) return;
    const safePlaylistId = typeof playlistId === "string" ? playlistId : null;
    const safeAlbum = album && typeof album.id === "string" && typeof album.text === "string" ? { id: album.id, text: album.text } : null;

    try {
      playerStateStore.updateVideoDetails(videoDetails, safePlaylistId, safeAlbum, likeStatus, hasFullMetadata === true);
    } catch (error) {
      log.warn("Ignored malformed video details from the music view", error instanceof Error ? error.message : error);
      return;
    }
    lastVideoId = videoDetails.videoId;
    lastPlaylistId = safePlaylistId;
  });

  ipcMain.on("ytmView:storeStateChanged", (event, queue, likeStatus, volume, muted, adPlaying) => {
    if (!senderIs(event, ytmView) || !Number.isFinite(volume) || volume < 0 || volume > 100) return;

    try {
      adMute.sync(event.sender, adPlaying === true && store.get("playback.autoMuteAds") !== false);
      playerStateStore.updateFromStore(queue, likeStatus, volume, muted, adPlaying);
    } catch (error) {
      log.warn("Ignored malformed player state from the music view", error instanceof Error ? error.message : error);
    }
  });

  ipcMain.on("ytmView:switchFocus", (event, context) => {
    if (!senderIs(event, ytmView) && !senderIs(event, mainWindow)) return;
    if (context !== "main" && context !== "ytm") return;
    if (!mainWindow || mainWindow.isDestroyed() || !ytmView || ytmView.webContents.isDestroyed()) return;

    if (context === "main") {
      if (mainWindow && ytmView.webContents.isFocused()) {
        mainWindow.webContents.focus();
      }
    } else if (context === "ytm" && !(store.get("appearance.smallDisplayMode") && !smallDisplayBrowsing)) {
      if (ytmView && mainWindow.webContents.isFocused()) {
        ytmView.webContents.focus();
      }
    }
  });

  ipcMain.on("ytmView:navigateDefault", event => {
    if (ytmView) {
      if (!senderIs(event, mainWindow)) return;

      loadMusicPage("https://music.youtube.com/");
    }
  });

  ipcMain.on("ytmView:recreate", event => {
    if (!senderIs(event, mainWindow)) return;

    if (applicationQuitting) return;
    // Manual retry must work even after automatic crash recovery stopped.
    ytmRecentCrashes = [];
    disposeYTMView();
    createYTMView();
  });

  ipcMain.handle("ytmView:getIntegrationScripts", event => {
    if (!senderIs(event, ytmView)) return;

    return ytmViewIntegrationScripts;
  });

  // Handle memory store ipc
  ipcMain.on("memoryStore:set", (event, key: string, value?: unknown) => {
    if (!senderIs(event, settingsWindow) || key !== "companionServerAuthWindowEnabled" || typeof value !== "boolean") return;
    if (value && (!store.get("integrations.companionServerEnabled") || !memoryStore.get("safeStorageAvailable"))) return;

    memoryStore.set(key, value);
  });

  ipcMain.on("memoryStore:subscribe", event => {
    if (!senderIs(event, settingsWindow) && !senderIs(event, mainWindow)) return;
    event.reply("memoryStore:stateChanged", memoryStore.snapshot());
  });

  // Handle settings store ipc
  ipcMain.on("settings:set", (event, key: string, value?: unknown) => {
    if (!senderIs(event, settingsWindow) || !individualSettings.has(key)) return;
    if (key === "playback.equalizer") value = normalizeEqualizerSettings(value);
    store.set(key, value);
  });

  ipcMain.on("settings:setMany", (event, values: Partial<SettingsSnapshot>) => {
    if (!senderIs(event, settingsWindow) || !values || typeof values !== "object" || Array.isArray(values)) return;

    const merged = mergeSettings(store.store, defaultSettings, values);
    if (Object.keys(merged).length) store.set(merged);
  });

  ipcMain.handle("settings:get", (event, key: string) => {
    if (typeof key !== "string") return;
    if (senderIs(event, ytmView)) {
      const settings = musicSettings(store.store);
      return Object.hasOwn(settings, key) ? settings[key as keyof typeof settings] : undefined;
    }
    if (!senderIs(event, settingsWindow)) return;
    const visible = settingsSnapshot(store.store);
    return Object.hasOwn(visible, key) ? visible[key as keyof typeof visible] : undefined;
  });

  ipcMain.handle("companions:list", event => {
    if (!senderIs(event, settingsWindow) || !memoryStore.get("safeStorageAvailable")) return [];
    return listCompanions(store);
  });

  ipcMain.handle("companions:revoke", (event, id: string) => {
    if (!senderIs(event, settingsWindow) || !memoryStore.get("safeStorageAvailable") || typeof id !== "string") return false;
    return revokeCompanion(store, id);
  });

  ipcMain.handle("listenBrainz:setToken", (event, value: string | null) => {
    if (!senderIs(event, settingsWindow) || !memoryStore.get("safeStorageAvailable")) return false;
    if (value !== null && (typeof value !== "string" || !value.trim() || value.length > 512)) return false;
    try {
      const encrypted = value === null ? null : safeStorage.encryptString(value.trim()).toString("hex");
      store.set("integrations.listenBrainzToken", encrypted);
      return true;
    } catch {
      log.warn("Could not update ListenBrainz credentials");
      return false;
    }
  });

  ipcMain.handle("plugins:list", async event => {
    if (!senderIs(event, settingsWindow)) return [];
    return listPluginManifests(path.join(app.getPath("userData"), "plugins"));
  });

  // Handle app ipc
  ipcMain.handle("app:getVersion", event => {
    if (!senderIs(event, settingsWindow)) return;

    return app.getVersion();
  });

  // The trusted Settings window can request a picker, never supply a path.
  let verifyingDownload = false;
  ipcMain.handle("app:verifyDownload", async event => {
    if (!senderIs(event, settingsWindow) || verifyingDownload) return { status: "cancelled" };
    verifyingDownload = true;
    try {
      const { canceled, filePaths } = await dialog.showOpenDialog(settingsWindow, {
        title: "Verify a YTM Desktop download",
        properties: ["openFile", "noResolveAliases", "dontAddToRecent"],
        filters: [{ name: "YTM Desktop downloads", extensions: ["exe", "zip", "deb", "rpm"] }]
      });
      if (canceled || filePaths.length !== 1 || !senderIs(event, settingsWindow)) return { status: "cancelled" };
      return await verifyDownload(filePaths[0], repository);
    } catch {
      return { status: "unavailable" };
    } finally {
      verifyingDownload = false;
    }
  });

  ipcMain.on("app:openRepository", event => {
    if (!senderIs(event, settingsWindow)) return;

    void shell.openExternal(repositoryUrl).catch(() => log.warn("Could not open repository"));
  });

  ipcMain.on("app:openReleases", event => {
    if (!senderIs(event, settingsWindow)) return;
    void shell.openExternal(releasesUrl).catch(() => log.warn("Could not open releases"));
  });

  ipcMain.on("app:checkForUpdates", event => {
    if (!senderIs(event, settingsWindow)) return;

    updates?.check();
  });

  ipcMain.on("app:restartApplicationForUpdate", event => {
    if (!senderIs(event, mainWindow) && !senderIs(event, settingsWindow)) return;

    updates?.restart();
  });

  log.info("Setup IPC handlers");

  const musicSession = session.fromPartition(app.isPackaged ? "persist:ytmview" : "persist:ytmview-dev");
  if (store.get("playback.blockAds") === true) setAdBlocking(musicSession, true);
  store.onDidChange("playback", (current, previous) => {
    if (current.blockAds !== previous.blockAds) setAdBlocking(musicSession, current.blockAds === true);
  });
  musicSession.setPermissionCheckHandler(
    (contents, permission, origin) => !!ytmView && contents === ytmView.webContents && permission === "fullscreen" && isMusicPage(origin)
  );
  musicSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(!!ytmView && contents === ytmView.webContents && permission === "fullscreen" && details.isMainFrame && isMusicPage(details.requestingUrl));
  });

  log.info("Setup permission handlers");

  // Register global shortcuts
  registerShortcuts();

  // Create the tray
  tray = new Tray(getTrayIconPath());
  trayContextMenu = Menu.buildFromTemplate([
    {
      label: "YouTube Music Desktop",
      type: "normal",
      enabled: false
    },
    {
      type: "separator"
    },
    {
      label: "Show/Hide Window",
      type: "normal",
      click: () => {
        if (mainWindow) {
          if (mainWindow.isVisible()) {
            mainWindow.hide();
          } else {
            mainWindow.show();
          }
        }
      }
    },
    {
      label: "Play/Pause",
      type: "normal",
      click: () => {
        sendRemoteCommand("playPause");
      }
    },
    {
      label: "Previous",
      type: "normal",
      click: () => {
        sendRemoteCommand("previous");
      }
    },
    {
      label: "Next",
      type: "normal",
      click: () => {
        sendRemoteCommand("next");
      }
    },
    {
      type: "separator"
    },
    {
      label: "Quit",
      type: "normal",
      click: () => {
        app.quit();
      }
    }
  ]);
  tray.setToolTip("YouTube Music Desktop");
  tray.setContextMenu(trayContextMenu);
  tray.on("click", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      } else {
        mainWindow.show();
      }
    }
  });

  log.info("Created tray icon");

  createMainWindow();
  log.info("Created main window");

  memoryStore.set("ytmViewLoading", true);
  memoryStore.set("ytmViewLoadingStatus", "Initializing YouTube Music...");

  // Update checks are independent of the player. Never hold the YouTube Music
  // renderer behind network or release-feed latency.
  updates?.check();

  // Integrations preflight initialization
  ytmViewIntegrationScripts["ratioVolume"] = ratioVolume.getYTMScripts().reduce<{ [name: string]: string }>((map, obj) => {
    map[obj.name] = obj.script;
    return map;
  }, {});

  // Create the YouTube Music view
  createYTMView();
  log.info("Created YTM view");

  // Setup taskbar features
  setupTaskbarFeatures();
  log.info("Setup taskbar features");

  // Integrations setup
  log.info("Starting enabled integrations");

  // NowPlayingNotifications
  if (store.get("general").showNotificationOnSongChange) {
    nowPlayingNotifications.enable();
    log.info("Integration enabled: Now playing notifications");
  }

  // CustomCSS
  if (store.get("appearance").customCSSEnabled) {
    customCss.provide(store, ytmView);
    customCss.enable();
    log.info("Integration enabled: Custom CSS");
  }

  // RatioVolume
  if (store.get("playback").ratioVolume) {
    ratioVolume.provide(ytmView);
    ratioVolume.enable();
    log.info("Integration enabled: Ratio volume");
  }

  // CompanionServer
  if (store.get("integrations").companionServerEnabled) {
    companionServer.provide(store, memoryStore, ytmView);
    companionServer.enable();
    log.info("Integration enabled: Companion server");
  }

  // DiscordPresence
  if (store.get("integrations").discordPresenceEnabled) {
    discordPresence.provide(memoryStore, store.get("integrations.discordShowPlaybackButton") ?? true, store.get("integrations.discordActivityDisplay") ?? 1);
    discordPresence.enable();
    log.info("Integration enabled: Discord presence");
  }

  nativeTheme.on("updated", setTrayIcon);
});

app.on("before-quit", () => {
  log.info("Application quitting\n\n");
  applicationQuitting = true;
  saveState();
});

app.on("open-url", (_, url) => {
  handleProtocol(url);
});

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on("window-all-closed", () => {
  if (!isDarwin) {
    app.quit();
  }
});

app.on("activate", () => {
  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (BrowserWindow.getAllWindows().length === 0) {
    createMainWindow();
    createYTMView();
  }
});

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and import them here.
