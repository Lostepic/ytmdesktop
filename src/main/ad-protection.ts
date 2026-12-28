import type { Session, WebContents } from "electron";
import { isMusicPage } from "./music-access";

// Let Chromium match only dedicated ad hosts and routes. Do not block
// /player or googlevideo streams: these also carry the music itself.
const adRequests = {
  urls: [
    "https://*.doubleclick.net/*",
    "https://*.googlesyndication.com/*",
    "https://*.googleadservices.com/*",
    "https://*.youtube.com/pagead/*",
    "https://www.google.com/pagead/*",
    ...[
      "https://*.youtube.com/get_midroll_info",
      "https://*.youtube.com/api/stats/ads",
      "https://*.youtube.com/youtubei/v1/player/ad_break",
      "https://youtubei.googleapis.com/youtubei/v1/player/ad_break"
    ].flatMap(route => [route, route + "?*"])
  ]
};

export function setAdBlocking(musicSession: Session, enabled: boolean) {
  if (!enabled) {
    musicSession.webRequest.onBeforeRequest(null);
    return;
  }
  musicSession.webRequest.onBeforeRequest(adRequests, ({ resourceType, webContents }, callback) => {
    // The sign-in and consent pages share this partition with the player.
    const cancel = resourceType !== "mainFrame" && !!webContents && !webContents.isDestroyed() && isMusicPage(webContents.getURL());
    callback({ cancel });
  });
}

// Mute the music view, not the media element, so changes to the user's own
// mute and volume controls during an ad survive the transition back to music.
export class AdMute {
  private owned?: WebContents;

  get active(): boolean {
    return !!this.owned && !this.owned.isDestroyed() && this.owned.isAudioMuted();
  }

  sync(contents: WebContents | undefined, shouldMute: boolean) {
    if (!shouldMute || this.owned !== contents) this.reset();
    if (!shouldMute || !contents || contents.isDestroyed() || contents.isAudioMuted()) return;
    contents.setAudioMuted(true);
    this.owned = contents;
  }

  reset() {
    if (this.active) this.owned.setAudioMuted(false);
    this.owned = undefined;
  }
}
