const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const EventEmitter = require("node:events");

(async () => {
  const root = path.resolve(__dirname, "..");
  const legacyGlob = require(require.resolve("glob", { paths: [path.dirname(require.resolve("rimraf"))] }));
  const globOpts = { cwd: root, ignore: ["yarn.lock"] };
  const pattern = "{package.json,yarn.lock}";
  assert.equal(legacyGlob.hasMagic(pattern), true);
  assert.deepEqual(legacyGlob.sync(pattern, globOpts), ["package.json"]);
  assert.deepEqual(await require("node:util").promisify(legacyGlob.glob)(pattern, globOpts), ["package.json"]);
  const parsed = require("typescript-eslint").parser.parseForESLint(fs.readFileSync(path.join(root, "src/shared/store/schema.ts"), "utf8"), {
    filePath: path.join(root, "src/shared/store/schema.ts"),
    project: "tsconfig.json",
    tsconfigRootDir: root
  });
  assert.ok(parsed.services.program, "patched minimatch must preserve typed parser project discovery");
  console.log("PASS: lint parser discovers typed projects with patched minimatch");
  const { default: Conf } = await import("conf");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ytmd-upgrade-test-"));
  const store = new Conf({ cwd: directory, defaults: { integrations: {} } });
  store.set("integrations.companionServerAuthTokens", "fixture");
  store.set("appearance.zoom", 80);
  const reloaded = new Conf({ cwd: directory });
  assert.equal(reloaded.get("integrations.companionServerAuthTokens"), "fixture");
  assert.equal(reloaded.get("appearance.zoom"), 80);
  console.log("PASS: Conf settings and saved companion credentials survive reload");

  const authBundle = await require("esbuild").build({
    entryPoints: [path.join(root, "src/main/integrations/companion-server/api-shared/auth.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
    external: ["electron"]
  });
  const authModule = { exports: {} };
  let now = 0;
  const timers = new Set();
  vm.runInNewContext(authBundle.outputFiles[0].text, {
    module: authModule,
    exports: authModule.exports,
    Date: { now: () => now },
    require: name => name === "crypto" ? { randomInt: max => max - 1 } : name === "electron" ? {} : require(name),
    setTimeout: (run, delay) => {
      assert.equal(delay, 60_000);
      const timer = { run, unref() {} };
      timers.add(timer);
      return timer;
    },
    clearTimeout: timer => timers.delete(timer)
  });
  const { getTemporaryAuthCode: issue, getIsTemporaryAuthCodeValidAndRemove: consume } = authModule.exports;
  const [first, other] = await Promise.all([issue("deck", "1.0.0", "Deck"), issue("obs", "2.0.0", "OBS")]);
  assert.equal(first, "9999");
  assert.equal(other, "0000", "a collision wraps around without waiting for a timer");
  const originalTimer = [...timers][0];
  assert.equal(consume("obs", first), false);
  assert.equal(consume("deck", first).appName, "Deck");
  assert.equal(consume("deck", first), false, "pairing codes are single use");
  assert.equal(timers.has(originalTimer), false);
  now = 10_000;
  assert.equal(await issue("deck", "1.0.1", "Updated Deck"), first);
  now = 60_000;
  originalTimer.run();
  assert.equal(consume("obs", other), false, "expired codes are invalid even before their timer runs");
  assert.equal(consume("deck", first).appVersion, "1.0.1", "an earlier timer cannot expire a reused code");
  assert.equal(timers.size, 0);
  console.log("PASS: immediate companion pairing, collisions, expiry, and one-time codes");

  const { outputFiles } = await require("esbuild").build({
    entryPoints: [path.join(__dirname, "../src/main/integrations/companion-server/index.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
    external: ["electron", "electron-log", "conf", "fastify", "socket.io"]
  });
  const module = { exports: {} };
  const ipcMain = new EventEmitter();
  vm.runInNewContext(outputFiles[0].text, {
    module,
    exports: module.exports,
    Buffer,
    process,
    console,
    setTimeout,
    clearTimeout,
    URL,
    TextEncoder,
    TextDecoder,
    require: name => {
      if (name === "electron") return { ipcMain, safeStorage: { decryptString: bytes => bytes.toString() } };
      if (name === "electron-log") return { warn() {}, info() {}, error() {} };
      return require(name);
    }
  });
  const commands = [];
  const tokens = ["toggle-test", "volume-test", "repeat-test"];
  store.set(
    "integrations.companionServerAuthTokens",
    Buffer.from(
      JSON.stringify(
        tokens.map((token, i) => ({
          id: String(i),
          token: crypto.createHash("sha256").update(token).digest("hex")
        }))
      )
    ).toString("hex")
  );
  const companion = new module.exports.default();
  let playlistChannel;
  const playlists = [{ id: "test-list", title: "Test playlist", thumbnails: [{ url: "https://example.com/art.jpg", width: 240, height: 240 }] }];
  const webContents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isCrashed: () => false,
    send: (...args) => {
      if (args[0] === "ytmView:getPlaylists") {
        playlistChannel = `ytmView:getPlaylists:response:${args[1]}`;
        queueMicrotask(() => {
          ipcMain.emit(playlistChannel, { sender: {} }, [{ id: "untrusted" }]);
          ipcMain.emit(playlistChannel, { sender: webContents }, playlists);
        });
      } else commands.push(args);
    }
  });
  companion.provide(store, { get: () => false }, { webContents });
  companion.createServer();
  const server = companion.fastifyServer;
  try {
    let response = await server.inject({ method: "GET", url: "/api/v1/state" });
    assert.equal(response.statusCode, 401);
    const payloads = [{ command: "playPause" }, { command: "setVolume", data: 65 }, { command: "repeatMode", data: 2 }];
    for (let i = 0; i < payloads.length; i++) {
      response = await server.inject({ method: "POST", url: "/api/v1/command", headers: { authorization: tokens[i] }, payload: payloads[i] });
      assert.equal(response.statusCode, 204, response.body);
    }
    assert.equal(commands[0][1], "playPause");
    assert.equal(commands[1][2], 65);
    assert.equal(commands[2][2], "ONE");
    response = await server.inject({
      method: "POST",
      url: "/api/v1/command",
      headers: { authorization: tokens[0] },
      payload: { command: "setVolume", data: 101 }
    });
    assert.equal(response.statusCode, 400);
    response = await server.inject({ method: "GET", url: "/api/v1/state", headers: { authorization: tokens[0] } });
    assert.equal(response.statusCode, 200);
    assert.ok(Object.hasOwn(response.json(), "player"));
    console.log("PASS: TypeBox 1/Fastify validates existing authenticated Stream Deck commands and rejects invalid input");
    response = await server.inject({ method: "GET", url: "/api/v1/playlists", headers: { authorization: tokens[0] } });
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json(), playlists);
    assert.equal(ipcMain.listenerCount(playlistChannel), 0);
    console.log("PASS: companion playlist artwork, trusted reply validation and request listener cleanup");

    const pause = () => new Promise(resolve => setTimeout(resolve, 150));
    const send = (token, payload) => server.inject({ method: "POST", url: "/api/v1/command", headers: { authorization: token }, payload });
    assert.equal(webContents.listenerCount("destroyed"), 0);
    assert.equal(webContents.listenerCount("render-process-gone"), 0);
    await pause();
    const interrupted = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      isCrashed: () => false,
      send: (_channel, id) => {
        playlistChannel = `ytmView:getPlaylists:response:${id}`;
        interrupted.isCrashed = () => true;
        interrupted.emit("render-process-gone");
      }
    });
    companion.provide(store, { get: () => false }, { webContents: interrupted });
    response = await server.inject({ method: "GET", url: "/api/v1/playlists", headers: { authorization: tokens[1] } });
    assert.equal(response.json().code, "YOUTUBE_MUSIC_UNVAILABLE");
    assert.equal(ipcMain.listenerCount(playlistChannel), 0);
    assert.equal(interrupted.listenerCount("destroyed"), 0);
    assert.equal(interrupted.listenerCount("render-process-gone"), 0);
    response = await send(tokens[0], { command: "next" });
    assert.equal(response.json().code, "YOUTUBE_MUSIC_UNVAILABLE");
    companion.provide(store, { get: () => false }, { webContents });
    assert.equal((await send(tokens[1], { command: "next" })).statusCode, 204);
    assert.equal(commands.at(-1)[1], "next");
    assert.equal((await send(tokens[2], { command: "playQueueIndex", data: 0.5 })).statusCode, 400);
    console.log("PASS: companion rejects interrupted playlist reads and recovers on a new player");
    response = await server.inject({ method: "GET", url: "/metadata", headers: { host: "attacker.example:9863" } });
    assert.equal(response.statusCode, 403, "a rebound DNS name must not reach the API");
    response = await server.inject({ method: "GET", url: "/metadata", headers: { host: "127.0.0.1:9863" } });
    assert.equal(response.statusCode, 200);
    await pause();
    response = await server.inject({
      method: "POST",
      url: "/api/v1/command",
      headers: { authorization: tokens[1] },
      payload: { command: "changeVideo", data: { videoId: "not a video id" } }
    });
    // Errors raised inside this test's VM realm are not Error instances to Fastify, so compare the code, not the status.
    assert.equal(response.json().code, "INVALID_CHANGE_REQUEST", response.body);
    await pause();
    response = await server.inject({ method: "POST", url: "/api/v1/command", headers: { authorization: tokens[2] }, payload: { command: "seekTo", data: 5 } });
    assert.equal(response.json().code, "INVALID_SEEK_POSITION", "seeking with nothing loaded is a client error, not a server fault");

    await server.listen({ host: "127.0.0.1", port: 0 });
    const WebSocket = require("ws");
    const connect = (headers, auth) =>
      new Promise(resolve => {
        const socket = new WebSocket(`ws://127.0.0.1:${server.server.address().port}/socket.io/?EIO=4&transport=websocket`, { headers });
        socket.on("error", () => {});
        socket.on("unexpected-response", (_request, reply) => resolve(`rejected ${reply.statusCode}`));
        socket.on("message", data => {
          const packet = data.toString();
          if (packet.startsWith("0{")) return socket.send(`40/api/v1/realtime,${JSON.stringify(auth)}`);
          if (!packet.startsWith("40/api/v1/realtime") && !packet.startsWith("44/api/v1/realtime")) return;
          socket.close();
          resolve(packet.startsWith("40") ? "connected" : "refused");
        });
      });
    assert.equal(await connect({ Origin: "https://attacker.example" }, { token: tokens[0] }), "rejected 400");
    assert.equal(await connect({ Host: "attacker.example:9863" }, { token: tokens[0] }), "rejected 400");
    // A token that is not a string used to throw inside the handshake and end the application.
    assert.equal(await connect({}, { token: { length: 1 } }), "refused");
    assert.equal(await connect({}, {}), "refused");
    assert.equal(await connect({}, { token: tokens[0] }), "connected");
    assert.equal(await connect({ Origin: "null" }, { token: tokens[0] }), "connected");
    assert.equal(await connect({ Origin: "file://" }, { token: tokens[0] }), "connected");
    console.log("PASS: companion rejects foreign hosts and website origins, malformed socket tokens and unsafe identifiers");
  } finally {
    await server.close();
  }

  class Media {
    get volume() {
      return this.value ?? 1;
    }
    set volume(value) {
      this.value = value;
    }
  }
  const context = { HTMLMediaElement: Media, window: {} };
  const enableVolumeRatio = vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, "../src/main/integrations/volume-ratio/script/enable.script.js"), "utf8"),
    context
  );
  enableVolumeRatio();
  const media = new Media();
  media.volume = 0.5;
  assert.equal(media.value, 0.125);
  assert.equal(media.volume, 0.5);
  assert.equal(Object.hasOwn(context, "get"), false);
  assert.equal(Object.hasOwn(context, "set"), false);
  console.log("PASS: volume ratio preserves its curve without leaking globals");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
