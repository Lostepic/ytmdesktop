const assert = require("node:assert/strict");
const path = require("node:path");
const vm = require("node:vm");
const esbuild = require("esbuild");

let now = 1000;
const requests = [];
async function load(relative, fetchOverride, overrides = {}) {
  const { outputFiles } = await esbuild.build({
    entryPoints: [path.join(__dirname, "../src/main", relative)],
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
    external: ["electron", "electron-log", "conf"]
  });
  const module = { exports: {} };
  vm.runInNewContext(outputFiles[0].text, {
    module,
    exports: module.exports,
    console,
    Buffer,
    URL,
    URLSearchParams,
    AbortController,
    AbortSignal,
    Date: class extends Date {
      static now() {
        return now;
      }
    },
    require: name => {
      if (name === "electron") return { app: { getVersion: () => "test" }, safeStorage: {} };
      if (name === "electron-log") return { warn() {}, info() {} };
      return require(name);
    },
    fetch:
      fetchOverride ??
      (async (_url, options) => {
        requests.push(Object.fromEntries(options.body));
        return { ok: true, json: async () => ({}) };
      }),
    ...overrides
  });
  return module.exports;
}

function state(progress, overrides = {}) {
  return {
    videoDetails: { id: "song", durationSeconds: 40, title: "Track", author: "Artist", isLive: false },
    videoProgress: progress,
    trackState: 1,
    adPlaying: false,
    queue: null,
    ...overrides
  };
}

(async () => {
  const { isMusicPage, musicNavigation, externalMusicLink, musicSettings, redactDiagnosticURLs } = await load("music-access.ts");
  for (const url of ["https://accounts.google.com/ServiceLogin", "https://accounts.google.co.uk/", "https://consent.youtube.com/"]) {
    assert.ok(musicNavigation(url));
    assert.equal(isMusicPage(url), false);
  }
  for (const url of ["http://music.youtube.com/", "https://music.youtube.com:444/", "https://user@music.youtube.com/", "https://music.youtube.com.invalid/", "file:///example", "invalid"]) {
    assert.equal(musicNavigation(url), null);
    assert.equal(externalMusicLink(url), null);
    assert.equal(isMusicPage(url), false);
  }
  assert.ok(isMusicPage("https://music.youtube.com/watch?v=example"));
  assert.equal(externalMusicLink("https://www.youtube.com/redirect"), null);
  assert.equal(externalMusicLink("https://www.youtube.com/redirect/?q=example"), null);
  assert.equal(externalMusicLink("https://music.youtube.com/watch?v=example"), "https://music.youtube.com/watch?v=example");
  assert.equal(externalMusicLink("https://support.google.com/youtube"), "https://support.google.com/youtube");
  const diagnostic = redactDiagnosticURLs(
    "ERR_ABORTED: https://accounts.google.com/signin?session=private\nHTTPS://music.youtube.com/search?q=private\nytmd://play/private file:///private/log\n    at main:11"
  );
  assert.ok(!diagnostic.includes("private"));
  assert.ok(diagnostic.includes("ERR_ABORTED"));
  assert.ok(diagnostic.endsWith("at main:11"));
  const shared = musicSettings({
    state: { windowBounds: "private" }, appearance: { customCSSPath: "private" },
    integrations: { companionServerAuthTokens: "private" }, shortcuts: { playPause: "private", volumeDelta: 7 }, playback: {}
  });
  assert.equal(shared.shortcuts.volumeDelta, 7);
  assert.equal(shared.playback.autoSkipAds, true, "existing profiles enable auto-skip without a migration");
  assert.ok(!JSON.stringify(shared).includes("private"));
  const { settingsSnapshot, mergeSettings, individualSettings } = await load("settings-access.ts");
  const current = {
    state: { lastUrl: "private" }, general: {}, appearance: {}, playback: {}, shortcuts: {},
    integrations: { companionServerEnabled: true, companionServerAuthTokens: "private-list", listenBrainzToken: "private-token" }
  };
  const visible = settingsSnapshot(current);
  assert.ok(!JSON.stringify(visible).includes("private"));
  assert.equal(visible.integrations.hasListenBrainzToken, true);
  assert.equal(individualSettings.has("integrations.companionServerAuthTokens"), false);
  assert.equal(individualSettings.has("integrations.listenBrainzToken"), false);
  const change = mergeSettings(current, current, {
    state: { lastUrl: "override" },
    integrations: { companionServerEnabled: false, companionServerAuthTokens: "stale", listenBrainzToken: null, hasListenBrainzToken: false }
  });
  assert.deepEqual(Object.keys(change), ["integrations"]);
  assert.deepEqual({ ...change.integrations }, { ...current.integrations, companionServerEnabled: false });
  const adDefaults = { blockAds: false, autoMuteAds: true, autoSkipAds: true };
  const preferences = { blockAds: true, autoMuteAds: false, autoSkipAds: false };
  const optedOut = mergeSettings(current, { ...current, playback: adDefaults }, { playback: preferences });
  assert.deepEqual({ ...optedOut.playback }, preferences);
  assert.equal(musicSettings({ ...current, ...optedOut }).playback.autoSkipAds, false);
  assert.equal(musicSettings({ ...current, ...optedOut }).playback.blockAds, undefined);
  assert.equal(musicSettings({ ...current, ...optedOut }).playback.autoMuteAds, undefined);
  console.log("PASS: Settings snapshots omit secrets; stale writes preserve new credentials");
  console.log("PASS: strict navigation, external links and limited player settings");

  const fs = require("node:fs");
  const downloads = fs.mkdtempDisposableSync(path.join(require("node:os").tmpdir(), "ytmd-check-"));
  try {
    const file = Buffer.alloc(330000, 42);
    const sha256 = require("node:crypto").createHash("sha256").update(file).digest("hex");
    const asset = { digest: "sha256:" + sha256, size: file.length };
    const release = { tag_name: "v3.5.7", draft: false, prerelease: false, assets: [] };
    const lookups = [];
    const { verifyDownload } = await load("verify-download.ts", async (url, options) => {
      lookups.push({ url, redirect: options.redirect, credentials: options.credentials, body: options.body });
      return { ok: true, json: () => release };
    });
    const verify = name => verifyDownload(path.join(downloads.path, name), "Lostepic/ytmdesktop");
    assert.equal((await verify("random.exe")).status, "unsupported");
    assert.equal(lookups.length, 0);
    const setup = "YTM Desktop-3.5.7 Setup.exe";
    for (const name of [
      "YTM.Desktop-darwin-arm64-3.5.7.zip", "YTM.Desktop-darwin-x64-3.5.7.zip",
      "youtube-music-desktop-app_3.5.7_amd64.deb", "youtube-music-desktop-app-3.5.7-1.x86_64.rpm", setup
    ]) {
      fs.writeFileSync(path.join(downloads.path, name), file);
      release.assets = [{ ...asset, name: name.replaceAll(" ", ".") }];
      const receipt = await verify(name);
      assert.deepEqual({ ...receipt }, { status: "match", name: release.assets[0].name, sha256 });
      assert.deepEqual(lookups.at(-1), {
        url: "https://api.github.com/repos/Lostepic/ytmdesktop/releases/tags/v3.5.7", redirect: "error", credentials: "omit", body: undefined
      });
    }
    // Simulate a replacement during hashing without relying on scheduler timing or symlink privileges.
    const info = fs.statSync(path.join(downloads.path, setup), { bigint: true });
    let entry = info, reads = 0, closed = false;
    const handle = {
      stat: async () => info,
      read: async (buffer, offset, length) => {
        entry = { ...info, ino: info.ino + 1n, isFile: () => true };
        file.copy(buffer, offset, reads, reads + length);
        reads += length;
        return { bytesRead: length };
      },
      close: async () => { closed = true; }
    };
    const simulated = await load("verify-download.ts", async () => ({ ok: true, json: () => release }), {
      require: name => name === "node:fs/promises" ? { open: async () => handle, lstat: async () => entry } : require(name)
    });
    const check = () => simulated.verifyDownload(setup, "Lostepic/ytmdesktop");
    assert.equal((await check()).status, "unsupported", "Never report a match for a replaced path");
    assert.equal(reads, file.length);
    assert.ok(closed);
    entry = { ...info, isFile: () => false };
    assert.equal((await check()).status, "unsupported", "Reject linked downloads");
    assert.equal(reads, file.length, "Do not read a link target");
    file[260000] = 0;
    fs.writeFileSync(path.join(downloads.path, setup), file);
    assert.equal((await verify(setup)).status, "mismatch", "Detect even a single changed byte");
    release.draft = true;
    assert.equal((await verify(setup)).status, "unavailable");
    release.draft = false;
    release.assets.push(release.assets[0]);
    assert.equal((await verify(setup)).status, "unavailable", "Ambiguous release files cannot pass");
    release.assets.pop();
    release.assets[0].digest = null;
    assert.equal((await verify(setup)).status, "unavailable", "Missing checksums cannot pass");
    console.log("PASS: local download verification for all five packages; modified and ambiguous files rejected");
  } finally {
    downloads.remove();
  }

  const deadlines = new Map();
  const clock = {
    setTimeout: (fn, delay) => { deadlines.set(fn, delay); return fn; },
    clearTimeout: fn => deadlines.delete(fn)
  };
  const { default: MemoryStore, expirePairing } = await load("memory-store/index.ts", undefined, clock);
  const permissions = new MemoryStore();
  expirePairing(permissions);
  const pairing = "companionServerAuthWindowEnabled";
  permissions.set(pairing, true);
  const [first] = deadlines.keys();
  assert.equal(deadlines.get(first), 300000);
  permissions.set("ytmViewLoading", true);
  assert.equal(deadlines.size, 1);
  assert.ok(deadlines.has(first));
  permissions.set(pairing, false);
  assert.equal(deadlines.size, 0);
  permissions.set(pairing, true);
  const [second] = deadlines.keys();
  assert.notEqual(second, first);
  second();
  assert.equal(permissions.get(pairing), false);
  assert.equal(deadlines.size, 0);
  console.log("PASS: pairing starts and expires independently of persistent settings");

  const { createUpdater } = await load("updates.ts", undefined, clock);
  const updater = new (require("node:events").EventEmitter)();
  let checks = 0, restarts = 0, installed = true;
  const events = [];
  updater.setFeedURL = opts => assert.equal(opts.url, "https://example.org/feed");
  updater.checkForUpdates = () => checks++;
  updater.quitAndInstall = () => restarts++;
  const update = createUpdater(updater, "https://example.org/feed", () => installed, true, state => events.push(state));
  update.check();
  update.check();
  assert.equal(checks, 0);
  assert.equal(deadlines.size, 1);
  const [check] = deadlines.keys();
  assert.equal(deadlines.get(check), 10000);
  now += 10000;
  check();
  updater.emit("update-available");
  update.restart();
  update.check();
  assert.equal(restarts, 0);
  assert.equal(checks, 1);
  updater.emit("error", new Error("download failed"));
  assert.equal(events.at(-1), "error");
  installed = false;
  update.check();
  assert.equal(checks, 1);
  assert.equal(events.at(-1), "error");
  installed = true;
  update.check();
  assert.equal(checks, 2);
  updater.emit("update-not-available");
  assert.equal(events.at(-1), "current");
  update.check();
  assert.equal(checks, 3);
  updater.emit("update-downloaded");
  assert.equal(events.at(-1), "ready");
  installed = false;
  update.restart();
  assert.equal(events.at(-1), "error");
  assert.equal(restarts, 0);
  installed = true;
  update.check();
  updater.emit("update-downloaded");
  updater.quitAndInstall = () => { throw new Error("Cannot restart"); };
  update.restart();
  assert.equal(events.at(-1), "error");
  updater.quitAndInstall = () => restarts++;
  update.check();
  updater.emit("update-downloaded");
  update.restart();
  update.restart();
  update.check();
  assert.equal(events.at(-1), "restarting");
  assert.equal(checks, 5);
  assert.equal(restarts, 1);
  console.log("PASS: first-run lock, duplicate checks, download retries, and explicit restart only");

  const { default: playerStore } = await load("player-state-store/index.ts");
  const queue = { items: [{ playlistPanelVideoRenderer: { videoId: "song", selected: true } }], repeatMode: "NONE" };
  playerStore.updateFromStore(queue, "LIKE", 20, false, false);
  const initialQueue = playerStore.getQueue();
  assert.equal(initialQueue.selectedItemIndex, 0);
  playerStore.updateFromStore(undefined, "LIKE", 45, true, true);
  assert.equal(playerStore.getQueue(), initialQueue, "Volume/mute/ad updates must reuse the mapped playlist");
  assert.equal(playerStore.getState().volume, 45);
  assert.equal(playerStore.getState().muted, true);
  assert.equal(playerStore.getState().adPlaying, true);
  playerStore.clearAd();
  assert.equal(playerStore.getState().adPlaying, false);
  assert.equal(playerStore.getState().muted, true);
  assert.equal(playerStore.getQueue(), initialQueue);
  playerStore.updateFromStore({ ...queue, items: [] }, "LIKE", 45, false, false);
  assert.notEqual(playerStore.getQueue(), initialQueue);
  assert.equal(playerStore.getQueue().items.length, 0);
  playerStore.updateFromStore(null, "LIKE", 45, false, false);
  assert.equal(playerStore.getQueue(), null);
  console.log("PASS: unchanged player queues retain identity; replacements and clears still propagate");

  const { smallDisplayQueue, smallDisplaySnapshot } = await load("small-display.ts");
  const ad = state(10, { adPlaying: true });
  assert.equal(smallDisplaySnapshot(ad).autoSkipAds, true);
  assert.equal(smallDisplaySnapshot(ad, false).autoSkipAds, false);
  assert.equal(smallDisplaySnapshot(ad, false).adPlaying, true);
  assert.equal(smallDisplaySnapshot(ad, false, true).adMuted, true);
  assert.equal(smallDisplaySnapshot(ad, true, false).adMuted, false);
  assert.equal(smallDisplaySnapshot(state(12), true, true).adMuted, false);
  const { AdMute } = await load("ad-protection.ts");
  const adMute = new AdMute();
  const audioView = () => ({
    muted: false, destroyed: false,
    isDestroyed() { return this.destroyed; },
    isAudioMuted() { assert.ok(!this.destroyed); return this.muted; },
    setAudioMuted(value) { assert.ok(!this.destroyed); this.muted = value; }
  });
  const firstView = audioView();
  const secondView = audioView();
  adMute.sync(firstView, true);
  adMute.sync(firstView, false);
  assert.equal(firstView.muted, false, "Turning off auto-mute during an ad restores sound");
  adMute.sync(firstView, true);
  adMute.sync(secondView, true);
  assert.equal(firstView.muted, false, "Release the previous music view");
  assert.equal(secondView.muted, true);
  adMute.reset();
  assert.equal(secondView.muted, false, "Navigating away from an ad restores sound");
  adMute.sync(secondView, true);
  secondView.destroyed = true;
  adMute.reset();
  assert.equal(adMute.active, false);
  console.log("PASS: ad mute releases on opt-out, view replacement, navigation and destruction");
  const tracks = Array.from({ length: 137 }, (_, index) => ({ videoId: "song-" + index }));
  const longQueue = { queue: { items: tracks.slice(0, 97), automixItems: tracks.slice(97), selectedItemIndex: 85 } };
  const middle = smallDisplayQueue(longQueue);
  assert.equal(middle.start, 60);
  assert.equal(middle.items.length, 60);
  assert.equal(middle.items.find(item => item.current).id, "song-85");
  assert.equal(middle.items.at(-1).id, "song-119");
  assert.equal(middle.hasMore, true);
  assert.equal(smallDisplayQueue(longQueue, 0).items[0].index, 0);
  const end = smallDisplayQueue(longQueue, 120);
  assert.equal(end.items.length, 17);
  assert.equal(end.items[0].id, "song-120");
  assert.equal(end.hasMore, false);
  assert.equal(smallDisplayQueue(longQueue, 600).start, 120);
  assert.equal(smallDisplayQueue({ queue: null }, 60).start, 0);
  console.log("PASS: bounded queue paging across playlist and automix, including shortened queues");

  const { visibleWindowBounds, settingsWindowPlacement, isCloseWindowShortcut } = await load("window-behavior.ts");
  const primary = { x: 0, y: 0, width: 1366, height: 768 };
  const left = { x: -1920, y: 0, width: 1920, height: 1080 };
  const saved = { x: -1700, y: 60, width: 1000, height: 700 };
  assert.equal(JSON.stringify(visibleWindowBounds(saved, [primary, left])), JSON.stringify(saved));
  const recovered = visibleWindowBounds(saved, [primary]);
  assert.ok(recovered.x >= 0 && recovered.y >= 0 && recovered.x + recovered.width <= primary.width);
  const oversized = visibleWindowBounds({ x: 0, y: 0, width: 4000, height: 2000 }, [primary]);
  assert.equal(oversized.width, primary.width);
  assert.equal(oversized.height, primary.height);
  const smallBounds = { x: -1800, y: 50, width: 420, height: 360 };
  assert.equal(JSON.stringify(visibleWindowBounds(smallBounds, [primary, left], { width: 320, height: 300 })), JSON.stringify(smallBounds));
  assert.ok(Number.isFinite(visibleWindowBounds({ ...saved, x: NaN }, [primary]).x));
  const showArea = { x: -871, y: 72, width: 871, height: 436 };
  const showSettings = settingsWindowPlacement(showArea, showArea);
  assert.equal(showSettings.y, showArea.y, "Settings must start below the work area's top edge");
  assert.equal(showSettings.height, 436);
  assert.ok(showSettings.minHeight <= showSettings.height);
  const tinyArea = { x: 400, y: -300, width: 400, height: 300 };
  const tinySettings = settingsWindowPlacement(tinyArea, tinyArea);
  assert.equal(tinySettings.minWidth, 400);
  assert.equal(tinySettings.minHeight, 300);
  const atEdge = settingsWindowPlacement({ x: 0, y: 0, width: 150, height: 120 }, primary);
  assert.equal(atEdge.x, 0);
  assert.equal(atEdge.y, 0);
  assert.equal(atEdge.height, 600);
  const input = { type: "keyDown", key: "w", control: true, meta: false, alt: false, shift: false, isAutoRepeat: false };
  assert.equal(isCloseWindowShortcut(input, false), true);
  assert.equal(isCloseWindowShortcut({ ...input, control: false, meta: true }, true), true);
  for (const change of [{ type: "keyUp" }, { alt: true }, { shift: true }, { isAutoRepeat: true }, { key: "q" }]) {
    assert.equal(isCloseWindowShortcut({ ...input, ...change }, false), false);
  }
  assert.equal(isCloseWindowShortcut(input, true), false);
  console.log("PASS: monitor recovery, display bounds and platform close shortcuts");

  const { ListeningSession } = await load("integrations/listening-session.ts");
  const session = new ListeningSession();
  session.update(state(0), 1000);
  session.update(state(0), 1500); // unrelated player event between progress samples
  session.update(state(1), 2000);
  session.update(state(30), 3000); // seek forward
  assert.equal(session.listenedSeconds, 1);
  session.update(state(30, { trackState: 0 }), 4000);
  session.update(state(30, { trackState: 0 }), 104000); // paused
  assert.equal(session.listenedSeconds, 1);
  session.update(state(31, { trackState: 2 }), 105000); // buffering
  session.update(state(32, { adPlaying: true, videoDetails: { id: "advertisement" } }), 106000);
  assert.equal(session.listenedSeconds, 1);
  assert.equal(session.sequence, 1);
  session.update(state(39), 107000);
  const sequence = session.sequence;
  session.update(state(0), 108000); // repeat
  assert.equal(session.sequence, sequence + 1);
  assert.equal(session.listenedSeconds, 0);
  console.log("PASS: seeks, pauses, buffering, ads and repeat boundaries");

  const Enhancements = (await load("integrations/enhancements/index.ts")).default;
  const enhancements = new Enhancements();
  enhancements.integrationSettings = { listenBrainzEnabled: true };
  const listens = [];
  enhancements.submitListen = async (_state, type) => listens.push(type);
  async function tick(progress, overrides) {
    now += 1000;
    await enhancements.onState(state(progress, overrides));
  }
  for (let i = 0; i < 40; i++) await tick(i);
  assert.equal(listens.filter(type => type === "single").length, 1);
  await tick(0);
  for (let i = 1; i < 20; i++) await tick(i);
  for (let i = 0; i < 100; i++) await tick(19, { trackState: 0 });
  assert.equal(listens.filter(type => type === "single").length, 1);
  await tick(19);
  await tick(20);
  assert.equal(listens.filter(type => type === "single").length, 2);
  assert.equal(listens.filter(type => type === "playing_now").length, 2);
  await tick(21);
  assert.equal(listens.filter(type => type === "single").length, 2);
  await tick(0, { videoDetails: { id: "other", durationSeconds: 0 } });
  assert.equal(listens.filter(type => type === "single").length, 2);
  console.log("PASS: ListenBrainz repeat scrobbles, paused time and missing queues");

  const pending = [];
  const SponsorEnhancements = (await load("integrations/enhancements/index.ts", () => new Promise(resolve => pending.push(resolve)))).default;
  const sponsor = new SponsorEnhancements();
  sponsor.integrationSettings = { sponsorBlockEnabled: true };
  sponsor.currentVideoId = "old";
  const oldLookup = sponsor.loadSponsorSegments("old");
  sponsor.sponsorRequest.abort();
  sponsor.currentVideoId = "new";
  const newLookup = sponsor.loadSponsorSegments("new");
  const segments = [{ UUID: "new-segment", segment: [10, 20], actionType: "skip" }];
  pending[1]({ ok: true, json: async () => segments });
  await newLookup;
  pending[0]({ ok: true, json: async () => [{ UUID: "stale-segment" }] });
  await oldLookup;
  assert.equal(sponsor.segments[0].UUID, "new-segment");
  const commands = [];
  sponsor.view = () => ({ webContents: { send: (...args) => commands.push(args) } });
  await sponsor.onState(state(12, { adPlaying: true, videoDetails: { id: "advertisement" } }));
  assert.equal(sponsor.currentVideoId, "new");
  assert.equal(pending.length, 2, "an ad must not start a SponsorBlock lookup");
  assert.equal(commands.length, 0);
  await sponsor.onState(state(12, { videoDetails: { id: "new" } }));
  assert.deepEqual(commands, [["remoteControl:execute", "seekTo", 20.05]], "resume SponsorBlock only on music");
  console.log("PASS: late SponsorBlock responses cannot replace the current track's segments");

  {
    const fs = require("node:fs/promises");
    const { listPluginManifests } = await load("plugin-manifests.ts");
    const { readLocalText } = await load("local-text.ts");
    const fixture = await fs.mkdtemp(path.join(require("node:os").tmpdir(), "ytmd-manifests-"));
    try {
      const css = path.join(fixture, "theme.css");
      const stylesheet = "/* 音楽 */ .player { color: red; }";
      await fs.writeFile(css, stylesheet);
      assert.equal(await readLocalText(css, Buffer.byteLength(stylesheet)), stylesheet);
      assert.equal(await readLocalText(css, Buffer.byteLength(stylesheet) - 1), null);
      assert.equal(await readLocalText(fixture, 1024), null);
      assert.equal(await readLocalText(path.join(fixture, "missing.css"), 1024), null);
      const directory = path.join(fixture, "plugins");
      assert.equal((await listPluginManifests(directory)).length, 0);
      const manifest = { id: "test.player", name: "Test player", permissions: ["player.read"] };
      const write = (name, data) => fs.writeFile(path.join(directory, name), typeof data === "string" ? data : JSON.stringify(data));
      await write("valid.json", { ...manifest, name: " Test player ", permissions: ["player.read", "player.read"], ignored: "not exposed" });
      await write("broken.json", "{");
      await write("large.json", JSON.stringify({ ...manifest, id: "large" }) + " ".repeat(65536));
      await write("ignored.txt", { ...manifest, id: "text" });
      await fs.mkdir(path.join(directory, "folder.json"));
      for (const [i, change] of [
        { id: "duplicate" }, { id: "duplicate" }, { id: "__proto__" }, { id: "constructor" },
        { id: "toString" }, { id: "prototype" }, { id: "../invalid" }, { id: 42 },
        { id: "empty", name: " " }, { id: "control", name: "a\nb" }, { id: "invalid", name: {} },
        { id: "unknown", permissions: ["player.read", "unknown"] }, { id: "nonstring", permissions: [true] }
      ].entries()) await write(`reject-${i}.json`, { ...manifest, ...change });
      const outside = path.join(fixture, "outside.json");
      await fs.writeFile(outside, JSON.stringify({ ...manifest, id: "outside" }));
      assert.equal((await listPluginManifests(outside)).length, 0, "A blocked directory must not fail Settings");
      try {
        const linkedFolder = path.join(fixture, "linked-folder");
        await fs.symlink(directory, linkedFolder, process.platform === "win32" ? "junction" : "dir");
        assert.equal((await listPluginManifests(linkedFolder)).length, 0, "A linked plugins directory must not be followed");
        const linked = path.join(directory, "linked.json");
        await fs.symlink(outside, linked, "file");
        assert.equal(await readLocalText(linked, 65536), null);
      } catch (error) {
        // Windows can disallow creating links without developer privileges.
        if (process.platform !== "win32" || error.code !== "EPERM") throw error;
      }
      assert.deepEqual(JSON.parse(JSON.stringify(await listPluginManifests(directory))), [manifest]);
    } finally {
      await fs.rm(fixture, { recursive: true, force: true });
    }
    console.log("PASS: limited declarative plugin discovery, invalid files and duplicate grants");
  }

  {
    // Exercise the Windows fallback even on hosts without permission to create symlinks.
    const info = { isFile: () => true, dev: 1n, ino: 2n, size: 3n };
    let entry = info, opens = 0, closes = 0, bytes = 0;
    const descriptor = {
      stat: async () => info,
      read: async (buffer, offset, length) => {
        assert.ok(length <= 4 - offset);
        buffer[offset] = 97;
        bytes++;
        return { bytesRead: 1 };
      },
      close: async () => { closes++; }
    };
    const { readLocalText } = await load("local-text.ts", undefined, {
      require: name => {
        if (name === "node:fs") return { constants: { O_RDONLY: 0 } };
        if (name === "node:fs/promises") return {
          open: async () => { opens++; return descriptor; },
          lstat: async () => { assert.equal(opens, closes + 1); return entry; }
        };
        return require(name);
      }
    });
    assert.equal(await readLocalText("growing.css", 3), null);
    assert.equal(bytes, 4, "Partial reads must stop at the original size plus one byte");
    entry = { ...info, ino: 3n };
    assert.equal(await readLocalText("replaced.json", 3), null);
    entry = { ...info, isFile: () => false };
    assert.equal(await readLocalText("linked.css", 3), null);
    assert.equal(bytes, 4, "Rejected paths must not read contents");
    assert.equal(opens, 3);
    assert.equal(closes, opens);
    console.log("PASS: bounded single-handle local text reads, size changes and link checks");
  }

  {
    // Exercise the actual shortcut callbacks without launching Electron or registering OS hotkeys.
    const ts = require("typescript");
    const text = await require("node:fs/promises").readFile(path.join(__dirname, "../src/main/application.ts"), "utf8");
    const source = ts.createSourceFile("application.ts", text, ts.ScriptTarget.Latest);
    const fn = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "registerShortcuts");
    const shortcuts = { playPause: "A", next: "A", previous: "invalid", shuffle: "reserved" };
    const callbacks = new Map(), failures = new Map(), sent = [];
    const context = {
      store: { get: () => shortcuts }, memoryStore: failures, log: { info() {} }, isMusicPage, ytmView: null,
      globalShortcut: {
        unregisterAll: () => callbacks.clear(),
        register(key, callback) {
          if (key === "invalid") throw new Error("Invalid accelerator");
          if (key === "reserved") return false;
          callbacks.set(key, callback);
          return true;
        }
      }
    };
    const register = vm.runInNewContext(ts.transpile(fn.getText(source), { target: ts.ScriptTarget.ES2022 }) + "\nregisterShortcuts", context);
    register();
    assert.deepEqual([...failures].filter(([, failed]) => failed).map(([key]) => key), [
      "shortcutsNextRegisterFailed", "shortcutsPreviousRegisterFailed", "shortcutsShuffleRegisterFailed"
    ]);
    callbacks.get("A")();
    context.ytmView = { webContents: { isDestroyed: () => true } };
    callbacks.get("A")();
    context.ytmView = { webContents: { isDestroyed: () => false, getURL: () => "https://accounts.google.com/" } };
    callbacks.get("A")();
    context.ytmView = { webContents: {
      isDestroyed: () => false, getURL: () => "https://music.youtube.com/", send: (...args) => sent.push(args),
      navigationHistory: { canGoBack: () => true, goBack: () => sent.push("back"), canGoForward: () => false }
    } };
    callbacks.get("A")();
    Object.assign(shortcuts, {
      playPause: "", next: "N", previous: "P", thumbsUp: "U", thumbsDown: "D",
      volumeUp: "I", volumeDown: "J", shuffle: "S", navigateBack: "B", navigateForward: "F"
    });
    register();
    assert.ok(!callbacks.has("A") && ![...failures.values()].some(Boolean));
    for (const key of ["N", "P", "U", "D", "I", "J", "S", "B", "F"]) callbacks.get(key)();
    const commands = ["playPause", "next", "previous", "toggleLike", "toggleDislike", "volumeUp", "volumeDown", "shuffle"];
    assert.deepEqual(sent, [...commands.map(cmd => ["remoteControl:execute", cmd]), "back"]);
    console.log("PASS: shortcut conflicts, invalid bindings, registration resets and live player commands");
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
