// Only YouTube's ad-specific controls. Never use Next, seek, the ad link,
// a countdown, or a text match (labels vary by language).
const player = ":is(#movie_player, ytmusic-player, ytmusic-player-bar, ytmusic-player-ads-renderer)";
const skipButton = `${player} :is(button, [role="button"]):is(.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern)`;

function available(button: HTMLElement): boolean {
  if (button.closest("a[href]")) return false;
  // The video itself can be hidden in compact mode. Inspect the control and
  // its ad overlay, not the visibility or layout of the enclosing music view.
  for (let node = button; node && !node.matches(player); node = node.parentElement) {
    if (node.matches(":disabled, [disabled], [hidden], [inert], [aria-hidden=true], [aria-disabled=true]")) return false;
    const style = getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
  }
  return true;
}

export class AdSkipController {
  private enabled = false;
  private playing = false;
  private timer: number | undefined;
  private clicked: HTMLElement | undefined;

  setEnabled(enabled: boolean) {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.sync();
  }

  setPlaying(playing: boolean) {
    if (playing === this.playing) return;
    this.playing = playing;
    this.sync();
  }

  private sync() {
    if (!this.enabled || !this.playing) {
      window.clearInterval(this.timer);
      this.timer = undefined;
      this.clicked = undefined;
    } else if (this.timer === undefined) {
      // Timers work in the hidden music view, where animation frames can stop.
      // Only run during ads; a second ad may reuse the first ad's control.
      this.timer = window.setInterval(() => this.check(), 300);
      this.check();
    }
  }

  private check() {
    const button = Array.from(document.querySelectorAll<HTMLElement>(skipButton)).find(available);
    if (button === this.clicked) return;
    this.clicked = button;
    button?.click();
  }
}
