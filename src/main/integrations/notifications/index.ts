import { Notification, NotificationConstructorOptions, nativeImage } from "electron";
import playerStateStore, { PlayerState, Thumbnail, VideoDetails, VideoState } from "../../player-state-store";
import IIntegration from "../integration";
import https from "https";

// Visualiser - https://apps.microsoft.com/store/detail/notifications-visualizer/9NBLGGH5XSL1?hl=en-gb&gl=gb&rtc=1
// Documentation / Examples - https://learn.microsoft.com/en-us/windows/apps/design/shell/tiles-and-notifications/adaptive-interactive-toasts?tabs=xml

const THUMBNAIL_TIMEOUT_MS = 5_000;
const THUMBNAIL_MAX_BYTES = 2 * 1024 * 1024;
const ARTWORK_HOST_SUFFIXES = [".googleusercontent.com", ".ytimg.com", ".ggpht.com"];

function isArtworkUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && ARTWORK_HOST_SUFFIXES.some(suffix => url.hostname.endsWith(suffix));
  } catch {
    return false;
  }
}

function getLowestResThumbnail(thumbnails: Thumbnail[]) {
  let currentWidth = 1024;
  let currentHeight = 1024;
  let url = null;
  for (const thumbnail of thumbnails) {
    // If the thumbnail is smaller than the current one, but bigger than 100x100
    if (thumbnail.width < currentWidth && thumbnail.height < currentHeight && thumbnail.width > 100 && thumbnail.height > 100) {
      currentWidth = thumbnail.width;
      currentHeight = thumbnail.height;
      url = thumbnail.url;
    }
  }
  return url;
}

function displayNotification(videoDetails: VideoDetails, imageData: string) {
  const notificationData: NotificationConstructorOptions = {
    title: videoDetails.title,
    body: videoDetails.author,
    silent: true,
    urgency: "low" // Linux only
  };

  if (imageData !== null) {
    const notificationImage = nativeImage.createFromDataURL("data:image/jpeg;base64," + imageData);

    notificationData.icon = notificationImage;
  }

  const notification = new Notification(notificationData);
  notification.show();
  setTimeout(() => {
    notification.close();
  }, 5 * 1000);
}

/**
 *
 * @param url
 * @returns Promise<string>
 */
function getUrlContents(url: string) {
  return new Promise((resolve, reject) => {
    // The address comes from the YouTube Music page, so only fetch artwork from the hosts it is served from.
    if (!isArtworkUrl(url)) {
      reject(new Error("Thumbnail is not hosted on a known artwork host"));
      return;
    }

    const request = https.get(url, { timeout: THUMBNAIL_TIMEOUT_MS }, res => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`Thumbnail request failed with status ${res.statusCode}`));
        return;
      }

      const data: Array<Buffer> = [];
      let received = 0;
      res.on("data", (chunk: Buffer) => {
        received += chunk.length;
        if (received > THUMBNAIL_MAX_BYTES) {
          request.destroy(new Error("Thumbnail exceeds the size limit"));
          return;
        }
        data.push(chunk);
      });

      res.on("end", () => {
        resolve(Buffer.concat(data).toString("base64"));
      });
      res.on("error", err => {
        reject(err);
      });
    });

    request.on("timeout", () => {
      request.destroy(new Error("Thumbnail request timed out"));
    });
    request.on("error", function (e) {
      reject(e);
    });
  });
}

export default class NowPlayingNotifications implements IIntegration {
  private isEnabled = false;
  private lastDetails: VideoDetails = null;
  private playerStateFunction: (state: PlayerState) => void;

  private async updateVideoDetails(state: PlayerState): Promise<void> {
    if (!this.isEnabled) {
      return;
    }

    if (state.videoDetails && state.trackState === VideoState.Playing) {
      if (this.lastDetails && this.lastDetails.id === state.videoDetails.id) {
        return;
      }

      this.lastDetails = state.videoDetails;

      if (state.videoDetails.thumbnails && state.videoDetails.thumbnails.length > 0) {
        getUrlContents(getLowestResThumbnail(state.videoDetails.thumbnails))
          .then(function (data: string) {
            displayNotification(state.videoDetails, data);
          })
          .catch(function () {
            displayNotification(state.videoDetails, null);
          });
      } else {
        displayNotification(state.videoDetails, null);
      }
    }
  }

  public provide(): void {
    throw new Error("Method not implemented.");
  }

  public enable(): void {
    if (!this.isEnabled) {
      this.playerStateFunction = (state: PlayerState) => this.updateVideoDetails(state);
      playerStateStore.addEventListener(this.playerStateFunction);
      this.isEnabled = true;
    }
  }
  public disable(): void {
    if (this.isEnabled) {
      playerStateStore.removeEventListener(this.playerStateFunction);
      this.isEnabled = false;
    }
  }

  public getYTMScripts(): { name: string; script: string }[] {
    return [];
  }
}
