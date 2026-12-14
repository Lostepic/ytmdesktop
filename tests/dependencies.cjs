const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const EventEmitter = require("node:events");

(async () => {
  const root = path.resolve(__dirname, "..");
  const installer = path.dirname(require.resolve("electron-winstaller"));
  const asar = require.resolve("@electron/asar", { paths: [installer] });
  const legacyGlob = require(require.resolve("glob", { paths: [path.dirname(asar)] }));
  const globOpts = { cwd: root, ignore: ["yarn.lock"] };
  const pattern = "{package.json,yarn.lock}";
  assert.equal(legacyGlob.hasMagic(pattern), true);
  assert.deepEqual(legacyGlob.sync(pattern, globOpts), ["package.json"]);
  assert.deepEqual(await require("node:util").promisify(legacyGlob.glob)(pattern, globOpts), ["package.json"]);
  // Exercise the installer's actual callback adapter, including process-exit cleanup.
  const scratch = require("node:child_process").execFileSync(process.execPath, ["-e", `
    const fs = require("node:fs");
    const path = require("node:path");
    require("electron-winstaller/lib/temp-utils").createTempDir("si-").then(dir => {
      fs.mkdirSync(path.join(dir, "nested"));
      process.stdout.write(dir);
    });
  `], { cwd: root, encoding: "utf8" });
  assert.equal(path.dirname(scratch), path.resolve(os.tmpdir()));
  assert.ok(path.basename(scratch).startsWith("si-"));
  assert.ok(!fs.existsSync(scratch), "temporary installer files must be cleaned on exit");
  console.log("PASS: installer scratch directory is created and cleaned on exit");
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
  let storageLocked = false;
  let decryptions = 0;
  const authStorage = {
    encryptString: text => Buffer.from(text),
    decryptString: bytes => {
      decryptions++;
      if (storageLocked) throw new Error("private storage error details");
      return bytes.toString();
    }
  };
  vm.runInNewContext(authBundle.outputFiles[0].text, {
    module: authModule,
    exports: authModule.exports,
    Buffer,
    Date: { now: () => now },
    require: name => name === "crypto" ? { ...crypto, randomInt: max => max - 1 } : name === "electron" ? { safeStorage: authStorage } : require(name),
    setTimeout: (run, delay) => {
      assert.equal(delay, 60_000);
      const timer = { run, unref() {} };
      timers.add(timer);
      return timer;
    },
    clearTimeout: timer => timers.delete(timer)
  });
  const { issue, consume } = authModule.exports.createPairingCodes();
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

  const { createAuthToken, isAuthValid, clearAuthTokenCache, listCompanions, revokeCompanion } = authModule.exports;
  store.set("integrations.companionServerAuthTokens", null);
  const deckToken = createAuthToken(store, "deck", "1.0.0", "Deck");
  const encryptedDeck = store.get("integrations.companionServerAuthTokens");
  const companions = structuredClone(listCompanions(store));
  const deckId = companions[0].id;
  assert.deepEqual(companions, [{ id: deckId, appId: "deck", appVersion: "1.0.0", appName: "Deck" }], "settings receives no token hashes or metadata");
  storageLocked = true;
  assert.equal(isAuthValid(store, deckToken)[0], false);
  assert.throws(() => listCompanions(store), /could not be read/);
  assert.throws(() => revokeCompanion(store, deckId), /could not be read/);
  assert.throws(() => createAuthToken(store, "obs", "1.0.0", "OBS"), { message: "Companion authorizations could not be read" });
  assert.equal(store.get("integrations.companionServerAuthTokens"), encryptedDeck, "a failed read must not overwrite existing pairings");
  storageLocked = false;
  assert.equal(isAuthValid(store, deckToken)[0], true, "retry after storage recovers without re-pairing");
  const reads = decryptions;
  assert.equal(isAuthValid(store, deckToken)[0], true);
  assert.equal(decryptions, reads, "successful reads stay cached");
  clearAuthTokenCache();
  assert.equal(isAuthValid(store, deckToken)[0], true);
  assert.equal(decryptions, reads + 1);
  const obsToken = createAuthToken(store, "obs", "1.0.0", "OBS");
  assert.equal(isAuthValid(store, deckToken)[0], true);
  assert.equal(isAuthValid(store, obsToken)[0], true);
  console.log("PASS: companion credentials survive storage failures, cache invalidation, and recovery");

  const beforeRevoke = store.get("integrations.companionServerAuthTokens");
  const { encryptString } = authStorage;
  authStorage.encryptString = () => { throw new Error("encryption failed"); };
  assert.equal(revokeCompanion(store, "deck"), false, "an app ID is not a pairing ID and must not trigger a write");
  assert.throws(() => revokeCompanion(store, deckId), /encryption failed/);
  assert.equal(store.get("integrations.companionServerAuthTokens"), beforeRevoke);
  authStorage.encryptString = encryptString;
  assert.equal(revokeCompanion(store, deckId), true);
  assert.equal(isAuthValid(store, deckToken)[0], false, "a revoked token is not retained in the cache");
  assert.equal(isAuthValid(store, obsToken)[0], true, "a pairing added after listing is preserved");
  const newDeckToken = createAuthToken(store, "deck", "1.1.0", "Deck");
  assert.equal(revokeCompanion(store, deckId), false, "a stale window cannot revoke a replacement pairing");
  assert.equal(isAuthValid(store, newDeckToken)[0], true);
  console.log("PASS: settings lists only companion details and revokes individual pairings safely");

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
  const memoryEvents = new EventEmitter();
  let pairing = false;
  const memoryStore = {
    get: key => key === "safeStorageAvailable" || (key === "companionServerAuthWindowEnabled" && pairing),
    set: (key, value) => {
      assert.equal(key, "companionServerAuthWindowEnabled");
      const previous = pairing;
      pairing = value;
      memoryEvents.emit("changed", { [key]: pairing }, { [key]: previous });
    },
    onStateChanged: fn => memoryEvents.on("changed", fn),
    removeOnStateChanged: fn => memoryEvents.off("changed", fn)
  };
  const prompts = [];
  const promptShown = Promise.withResolvers();
  class ApprovalWindow extends EventEmitter {
    constructor({ webPreferences }) {
      super();
      this.requestId = webPreferences.additionalArguments[0];
      this.webContents = Object.assign(new EventEmitter(), { mainFrame: {}, setWindowOpenHandler() {} });
      prompts.push(this);
    }
    loadFile() {}
    show() { promptShown.resolve(); }
    flashFrame() {}
    isDestroyed() { return this.closed === true; }
    close() {
      this.closed = true;
      this.emit("closed");
    }
  }
  vm.runInNewContext(outputFiles[0].text, {
    module,
    exports: module.exports,
    __dirname,
    ALL_WINDOWS_VITE_DEV_SERVER_URL: null,
    // Fastify checks instanceof Error before translating a thrown error into an HTTP status.
    Error,
    setInterval,
    clearInterval,
    Buffer,
    process,
    console,
    setTimeout,
    clearTimeout,
    URL,
    TextEncoder,
    TextDecoder,
    require: name => {
      if (name === "electron") return { ipcMain, BrowserWindow: ApprovalWindow, safeStorage: { decryptString: bytes => bytes.toString(), encryptString: text => Buffer.from(text) } };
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
    mainFrame: { url: "https://music.youtube.com/" },
    isDestroyed: () => false,
    isCrashed: () => false,
    send: (...args) => {
      if (args[0] === "ytmView:getPlaylists") {
        playlistChannel = `ytmView:getPlaylists:response:${args[1]}`;
        queueMicrotask(() => {
          ipcMain.emit(playlistChannel, { sender: {} }, [{ id: "untrusted" }]);
          ipcMain.emit(playlistChannel, { sender: webContents, senderFrame: { url: "https://music.youtube.com/" } }, [{ id: "subframe" }]);
          ipcMain.emit(playlistChannel, { sender: webContents, senderFrame: webContents.mainFrame }, playlists);
        });
      } else commands.push(args);
    }
  });
  companion.provide(store, memoryStore, { webContents });
  companion.listenPort = 0;
  await companion.enable();
  const server = companion.fastifyServer;
  assert.ok(server?.server.listening);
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
    companion.provide(store, memoryStore, { webContents: interrupted });
    response = await server.inject({ method: "GET", url: "/api/v1/playlists", headers: { authorization: tokens[1] } });
    assert.equal(response.json().code, "YOUTUBE_MUSIC_UNVAILABLE");
    assert.equal(ipcMain.listenerCount(playlistChannel), 0);
    assert.equal(interrupted.listenerCount("destroyed"), 0);
    assert.equal(interrupted.listenerCount("render-process-gone"), 0);
    response = await send(tokens[0], { command: "next" });
    assert.equal(response.json().code, "YOUTUBE_MUSIC_UNVAILABLE");
    companion.provide(store, memoryStore, { webContents });
    assert.equal((await send(tokens[1], { command: "next" })).statusCode, 204);
    assert.equal(commands.at(-1)[1], "next");
    assert.equal((await send(tokens[2], { command: "playQueueIndex", data: 0.5 })).statusCode, 400);
    console.log("PASS: companion rejects interrupted playlist reads and recovers on a new player");
    response = await server.inject({ method: "GET", url: "/metadata", headers: { host: "attacker.example:9863" } });
    assert.equal(response.statusCode, 403, "a rebound DNS name must not reach the API");
    response = await server.inject({ method: "GET", url: "/metadata", headers: { host: "127.0.0.1:9863" } });
    assert.equal(response.statusCode, 200);
    const metadata = headers => server.inject({ method: "GET", url: "/metadata", headers });
    for (const origin of ["file://", "null", "http://localhost:9863", "http://[::1]:9863", "https://127.0.0.1"]) {
      assert.equal((await metadata({ origin })).statusCode, 200, origin);
    }
    for (const origin of ["https://example.com", "custom://example.com", "file://example.com", "http://localhost/path"]) {
      assert.equal((await metadata({ origin })).statusCode, 403, origin);
    }
    assert.equal((await metadata({ host: "localhost:65536" })).statusCode, 403);
    const appId = "deck";
    const requestCode = () => server.inject({
      method: "POST", url: "/api/v1/auth/requestcode", payload: { appId, appName: "Stream Deck", appVersion: "1.0.0" }
    });
    const requestApproval = code => server.inject({ method: "POST", url: "/api/v1/auth/request", payload: { appId, code } });
    const burst = () => Promise.all(Array.from({ length: 21 }, requestCode));
    assert.equal((await burst()).filter(reply => reply.statusCode === 429).length, 1);
    memoryStore.set("companionServerAuthWindowEnabled", true);
    const attempts = await burst();
    assert.equal(attempts.filter(reply => reply.statusCode === 200).length, 20);
    assert.equal(attempts.filter(reply => reply.statusCode === 429).length, 1);
    const [firstCode, pendingCode] = attempts.filter(reply => reply.statusCode === 200).map(reply => reply.json().code);
    const pendingApproval = Promise.resolve(requestApproval(pendingCode));
    await Promise.race([promptShown.promise, pendingApproval.then(reply => assert.fail(reply.body))]);
    assert.equal(prompts.length, 1);
    memoryStore.set("companionServerAuthWindowEnabled", false);
    memoryStore.set("companionServerAuthWindowEnabled", true);
    assert.equal(prompts[0].closed, true);
    assert.equal((await pendingApproval).json().code, "AUTHORIZATION_DENIED");
    assert.equal(ipcMain.listenerCount(`companionAuthorization:result:${prompts[0].requestId}`), 0);
    assert.equal((await requestApproval(firstCode)).json().code, "AUTHORIZATION_INVALID");
    assert.equal((await requestCode()).statusCode, 200, "a new pairing session gets a fresh retry budget");
    console.log("PASS: independent pairing retry budgets, burst cap and immediate session reset");
    assert.equal(prompts.length, 1, "an unused code cannot cross pairing sessions");
    memoryStore.set("companionServerAuthWindowEnabled", false);
    console.log("PASS: closing pairing cancels approval dialogs and invalidates unused codes");
    await pause();
    response = await server.inject({
      method: "POST",
      url: "/api/v1/command",
      headers: { authorization: tokens[1] },
      payload: { command: "changeVideo", data: { videoId: "not a video id" } }
    });
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().code, "INVALID_CHANGE_REQUEST", response.body);
    await pause();
    response = await server.inject({ method: "POST", url: "/api/v1/command", headers: { authorization: tokens[2] }, payload: { command: "seekTo", data: 5 } });
    assert.equal(response.json().code, "INVALID_SEEK_POSITION", "seeking with nothing loaded is a client error, not a server fault");

    const WebSocket = require("ws");
    const connect = (headers, auth, keepOpen = false) =>
      new Promise(resolve => {
        const socket = new WebSocket(`ws://127.0.0.1:${server.server.address().port}/socket.io/?EIO=4&transport=websocket`, { headers });
        socket.on("error", () => {});
        socket.on("unexpected-response", (_request, reply) => resolve(`rejected ${reply.statusCode}`));
        socket.on("message", data => {
          const packet = data.toString();
          if (packet.startsWith("0{")) return socket.send(`40/api/v1/realtime,${JSON.stringify(auth)}`);
          if (!packet.startsWith("40/api/v1/realtime") && !packet.startsWith("44/api/v1/realtime")) return;
          if (keepOpen && packet.startsWith("40")) return resolve(socket);
          socket.close();
          resolve(packet.startsWith("40") ? "connected" : "refused");
        });
      });
    assert.equal(await connect({ Origin: "https://attacker.example" }, { token: tokens[0] }), "rejected 400");
    assert.equal(await connect({ Origin: "custom://example.com" }, { token: tokens[0] }), "rejected 400");
    assert.equal(await connect({ Host: "attacker.example:9863" }, { token: tokens[0] }), "rejected 400");
    // A token that is not a string used to throw inside the handshake and end the application.
    assert.equal(await connect({}, { token: { length: 1 } }), "refused");
    assert.equal(await connect({}, {}), "refused");
    assert.equal(await connect({}, { token: tokens[0] }), "connected");
    assert.equal(await connect({ Origin: "null" }, { token: tokens[0] }), "connected");
    assert.equal(await connect({ Origin: "file://" }, { token: tokens[0] }), "connected");
    console.log("PASS: companion rejects foreign hosts and website origins, malformed socket tokens and unsafe identifiers");
    memoryStore.set("companionServerAuthWindowEnabled", true);
    ApprovalWindow.prototype.show = function () {
      setImmediate(() => {
        ipcMain.emit(`companionAuthorization:result:${this.requestId}`, { sender: this.webContents, senderFrame: {} }, false);
        ipcMain.emit(`companionAuthorization:result:${this.requestId}`, { sender: this.webContents, senderFrame: this.webContents.mainFrame }, true);
      });
    };
    const approved = await requestApproval((await requestCode()).json().code);
    assert.equal(approved.statusCode, 200, approved.body);
    assert.equal(pairing, false);
    assert.equal(await connect({ Origin: "file://" }, { token: approved.json().token }), "connected");
    console.log("PASS: a newly approved Stream Deck companion can connect after pairing closes");
    const kept = await connect({}, { token: approved.json().token }, true);
    const revoked = await connect({}, { token: tokens[0] }, true);
    const waitForClose = socket => EventEmitter.once(socket, "close", { signal: AbortSignal.timeout(5000) });
    const disconnected = waitForClose(revoked);
    assert.equal(revokeCompanion(store, "0"), true);
    await disconnected;
    assert.equal(kept.readyState, WebSocket.OPEN);
    const closed = waitForClose(kept);
    await Promise.all([companion.disable(), closed]);
    assert.equal(server.server.listening, false);
    console.log("PASS: revocation disconnects only its live client; server shutdown drains open sockets");
  } finally {
    await companion.disable();
    assert.equal(memoryEvents.listenerCount("changed"), 0);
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
