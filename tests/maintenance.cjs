const assert = require("node:assert/strict");
const path = require("node:path");
const vm = require("node:vm");
const esbuild = require("esbuild");

let now = 1000;
const requests = [];
async function load(relative, fetchOverride) {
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
      })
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
  playerStore.updateFromStore({ ...queue, items: [] }, "LIKE", 45, false, false);
  assert.notEqual(playerStore.getQueue(), initialQueue);
  assert.equal(playerStore.getQueue().items.length, 0);
  playerStore.updateFromStore(null, "LIKE", 45, false, false);
  assert.equal(playerStore.getQueue(), null);
  console.log("PASS: unchanged player queues retain identity; replacements and clears still propagate");

  const { smallDisplayQueue } = await load("small-display.ts");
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
  console.log("PASS: late SponsorBlock responses cannot replace the current track's segments");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
