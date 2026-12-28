const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ytmd-settings-test-"));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = require("node:child_process").spawnSync(require("electron"), [__filename, profile], { env, stdio: "inherit" });
  if (result.error) console.error(result.error);
  process.exit(result.status ?? 1);
} else {
  const { app, BrowserWindow, ipcMain } = require("electron");
  app.setPath("userData", process.argv[2]);
  const values = { general: {}, appearance: { zoom: 80 }, playback: {}, integrations: {
    companionServerEnabled: true, listenBrainzEnabled: true, hasListenBrainzToken: true
  }, shortcuts: {} };
  const devices = [{ id: "record-1", appName: "Test Deck", appId: "deck", appVersion: "1.0" }];
  const saved = [];
  ipcMain.on("settings:set", (_event, key, value) => {
    saved.push([key, value]);
  });
  ipcMain.handle("settings:get", (_event, key) => values[key] ?? {});
  const memory = { safeStorageAvailable: true, updateState: "downloading" };
  let subscriptions = 0;
  ipcMain.on("memoryStore:subscribe", event => {
    subscriptions++;
    event.reply("memoryStore:stateChanged", memory);
  });
  const actions = [];
  for (const channel of ["app:openRepository", "app:openReleases", "app:checkForUpdates", "app:restartApplicationForUpdate"]) {
    ipcMain.on(channel, () => actions.push(channel));
  }
  const verificationRequests = [];
  let selectedDownload;
  ipcMain.handle("app:verifyDownload", (_event, ...args) => {
    verificationRequests.push(args);
    return selectedDownload;
  });
  const preloadSource = fs.readFileSync(path.join(__dirname, "../src/renderer/windows/settings/preload.ts"), "utf8");
  for (const [, channel] of preloadSource.matchAll(/ipcRenderer\.invoke\("([^"]+)"/g)) {
    if (channel === "app:verifyDownload") continue;
    ipcMain.handle(channel, (event, value) => {
      if (channel === "companions:list") return devices;
      if (channel === "companions:revoke") {
        saved.push([channel, value]);
        devices.length = 0;
        event.sender.send("companions:changed");
        return true;
      }
      if (channel === "listenBrainz:setToken") {
        saved.push([channel, value]);
        return true;
      }
      return channel === "app:getVersion" ? require("../package.json").version : channel.includes("list") ? [] : false;
    });
  }
  app
    .whenReady()
    .then(async () => {
      const timeout = setTimeout(() => {
        console.error("Built Settings timed out");
        app.exit(1);
      }, 20000);
      try {
        const window = new BrowserWindow({
          show: false,
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            preload: path.join(__dirname, "../.vite/renderer/windows/settings/preload.cjs")
          }
        });
        let preloadError = null;
        window.webContents.on("preload-error", (_event, _file, error) => {
          preloadError = error;
        });
        window.webContents.setZoomFactor(0.8);
        await window.loadFile(path.join(__dirname, "../.vite/renderer/windows/settings/index.html"));
        const text = () => window.webContents.executeJavaScript("document.body.innerText");
        for (let i = 0; i < 100 && (await text()).includes("Loading settings"); i++) await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal(preloadError, null);
        assert.ok(!(await text()).includes("Settings could not be loaded"));
        assert.ok((await text()).includes("Startup, notifications, and desktop behaviour."));
        await window.webContents.executeJavaScript("[...document.querySelectorAll('button')].find(b => b.textContent.trim().endsWith('Appearance')).click()");
        assert.ok((await text()).includes("Interface scale"));
        await window.webContents.executeJavaScript("[...document.querySelectorAll('button')].find(b => b.textContent.trim().endsWith('Playback')).click()");
        assert.ok((await text()).includes("10-band equalizer"));
        assert.equal(await window.webContents.executeJavaScript("document.querySelectorAll('.eq-band input[type=range]').length"), 10);
        await window.webContents.executeJavaScript(
          "(() => { const select = document.querySelector('.eq-toolbar select'); select.value = 'Bass boost'; select.dispatchEvent(new Event('change', {bubbles:true})); })()"
        );
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.ok(
          saved.some(([key, value]) => key === "playback.equalizer" && value.gains[0] === 4),
          "preset must persist through the built preload"
        );
        await window.webContents.executeJavaScript(
          "(() => { const slider = [...document.querySelectorAll('.equalizer .ytmd-setting')].find(b => b.textContent.includes('Preamp (dB)')).querySelector('input[type=range]'); slider.value = '-3.5'; slider.dispatchEvent(new Event('input', {bubbles:true})); slider.dispatchEvent(new Event('change', {bubbles:true})); })()"
        );
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.ok(
          saved.some(([key, value]) => key === "playback.equalizer" && value.preampDb === -3.5),
          "range values must persist as numbers"
        );
        const layout = await window.webContents.executeJavaScript(
          "[...document.querySelectorAll('.eq-band')].every(b => b.getBoundingClientRect().width > 100 && b.scrollWidth <= b.clientWidth + 1)"
        );
        assert.ok(layout, "EQ labels and sliders must fit at 80% interface scale");
        const run = js => window.webContents.executeJavaScript(js);
        const waitFor = async condition => {
          for (let n = 0; n < 100; n++) {
            if (await run(condition)) return;
            await new Promise(resolve => setTimeout(resolve, 30));
          }
          assert.fail("Settings did not reach " + condition);
        };
        const adLabels = { blockAds: "Block ads", autoSkipAds: "Auto-skip video ads", autoMuteAds: "Auto-mute ads" };
        const adToggle = key => `[...document.querySelectorAll('.ad-controls .ytmd-setting')]
          .find(row => row.querySelector('.name')?.textContent.trim() === ${JSON.stringify(adLabels[key])})?.querySelector('input[type=checkbox]')`;
        const defaults = { blockAds: false, autoSkipAds: true, autoMuteAds: true };
        for (const [key, checked] of Object.entries(defaults)) {
          assert.equal(await run(`${adToggle(key)}?.checked`), checked, `${key} should use its default on existing profiles`);
        }
        assert.ok((await text()).includes("YouTube may restrict playback"));
        const changed = { ...defaults };
        // Both fallback controls must be usable with blocking off.
        for (const key of ["autoMuteAds", "autoSkipAds", "blockAds"]) {
          const savedPlayback = new Promise(resolve => ipcMain.once("settings:setMany", (_event, changes) => resolve(changes.playback)));
          await run(`${adToggle(key)}.click()`);
          changed[key] = !changed[key];
          const playback = await savedPlayback;
          for (const [name, checked] of Object.entries(changed)) {
            assert.equal(playback[name], checked, `Changing ${key} should persist the correct ${name} preference`);
          }
        }
        const syncAds = async (next, previous) => {
          window.webContents.send("settings:stateChanged", { ...values, playback: next }, { ...values, playback: previous });
          for (const [key, checked] of Object.entries(next)) await waitFor(`${adToggle(key)}?.checked === ${checked}`);
        };
        await syncAds(defaults, changed);
        await syncAds(changed, defaults);
        await run("[...document.querySelectorAll('button')].find(b => b.textContent.trim().endsWith('General')).click()");
        const search = query => run(`(() => {
          const input = document.querySelector('[aria-label="Search settings"]');
          input.value = ${JSON.stringify(query)};
          input.dispatchEvent(new Event('input', {bubbles: true}));
        })()`);
        for (const [key, term] of Object.entries({ blockAds: "block ads", autoSkipAds: "video ads", autoMuteAds: "mute ads" })) {
          await search(term);
          await waitFor(`${adToggle(key)}?.offsetWidth > 0`);
          assert.equal(await run(`${adToggle(key)}.checked`), changed[key]);
        }
        await search("");
        await waitFor("!document.querySelector('.playback-tab')");
        console.log("PASS: independent ad controls, defaults, persistence, live changes and settings search");
        assert.equal(await run("typeof window.ytmd.safeStorage"), "undefined");
        await run("[...document.querySelectorAll('button')].find(b => b.textContent.trim().endsWith('Integrations')).click()");
        await waitFor("document.body.innerText.includes('Test Deck')");
        await run("document.querySelector('.authorized-companions-table button').click()");
        await waitFor("document.body.innerText.includes('No authorized companions')");
        assert.ok(saved.some(([key, value]) => key === "companions:revoke" && value === "record-1"));
        assert.equal(await run("document.querySelector('.token-controls input').value"), "");
        await run(`(() => {
          const input = document.querySelector('.token-controls input');
          input.value = 'test-only';
          input.dispatchEvent(new Event('input', {bubbles: true}));
        })()`);
        await run("document.querySelector('.token-controls button[type=submit]').click()");
        await waitFor("!document.querySelector('.token-controls input').value");
        assert.ok(saved.some(([key, value]) => key === "listenBrainz:setToken" && value === "test-only"));
        await run("document.querySelector('.token-controls button[type=button]').click()");
        await waitFor("!document.querySelector('.token-controls button[type=button]')");
        assert.ok(saved.some(([key, value]) => key === "listenBrainz:setToken" && value === null));
        console.log("PASS: no generic storage bridge; revoke by pairing ID and replace or clear a write-only token");
        await run("document.querySelector('.content').scrollTop = 800");
        await run("[...document.querySelectorAll('button')].find(b => b.textContent.trim().endsWith('About')).click()");
        assert.ok((await text()).includes(require("../package.json").version));
        assert.equal(await run("document.querySelector('.content').scrollTop"), 0, "About must open at the top");
        const buildInfo = await run("document.querySelector('.version-info').innerText");
        assert.ok(buildInfo.includes(process.versions.electron));
        assert.ok(buildInfo.includes(process.arch));
        assert.ok(buildInfo.includes(({ win32: "Windows", darwin: "macOS", linux: "Linux" })[process.platform]));
        assert.equal(subscriptions, 1);
        assert.ok((await text()).includes("Downloading update"));
        assert.ok(await run("document.querySelector('.update-check-button').disabled"));
        const showUpdate = async (state, label) => {
          memory.updateState = state;
          window.webContents.send("memoryStore:stateChanged", memory);
          await waitFor("document.body.innerText.includes(" + JSON.stringify(label) + ")");
        };
        await showUpdate("error", "Try again");
        await run("document.querySelector('.update-check-button').click()");
        await showUpdate("checking", "Checking for updates");
        await showUpdate("current", "up to date");
        assert.ok(!(await text()).includes("Update failed"));
        await showUpdate("ready", "Restart to update");
        await run("document.querySelector('.update-button').click()");
        await showUpdate("disabled", "View latest release");
        await run("[...document.querySelectorAll('.repository-button')].find(b => b.textContent.includes('View latest release')).click()");
        await waitFor("!document.querySelector('.update-check-button')");
        assert.deepEqual(actions, ["app:checkForUpdates", "app:restartApplicationForUpdate", "app:openReleases"]);
        const opened = new Promise(resolve => ipcMain.once("app:openRepository", resolve));
        await run("document.querySelector('header .repository-button').click()");
        await opened;
        assert.equal(actions.at(-1), "app:openRepository");
        console.log("PASS: Settings restores update progress, retries, restarts and links to manual releases");
        assert.ok((await text()).includes("The file stays on this device."));
        assert.equal(verificationRequests.length, 0, "Verification must be opt-in");
        const download = { name: "YTM.Desktop-darwin-arm64-3.5.7.zip", sha256: "a1".repeat(32) };
        for (const [status, expected] of [
          ["mismatch", "Do not run this file"], ["cancelled", "Verification cancelled"],
          ["unavailable", "Could not verify"], ["unsupported", "Choose a YTM Desktop release"],
          ["match", "not that it is safe"]
        ]) {
          const selection = Promise.withResolvers();
          selectedDownload = selection.promise;
          await run("document.querySelector('.verify-button').click()");
          await waitFor("document.querySelector('.verify-button').disabled");
          assert.ok(!(await text()).includes(download.sha256), "Never reuse the previous file's result");
          await run("document.querySelector('.verify-button').click()");
          const hasDigest = status === "match" || status === "mismatch";
          selection.resolve(hasDigest ? { status, ...download } : { status });
          await waitFor(`document.querySelector('.receipt')?.dataset.status === '${status}' && !document.querySelector('.verify-button').disabled`);
          const receipt = await run("document.querySelector('.receipt').innerText");
          assert.ok(receipt.includes(expected), receipt);
          assert.equal(receipt.includes(download.name), hasDigest);
          assert.equal(receipt.includes(download.sha256), hasDigest);
        }
        assert.deepEqual(verificationRequests, [[], [], [], [], []], "One native chooser per check, with no renderer-controlled arguments");
        assert.equal(actions.length, 4, "Verification must not open anything or start an update");
        console.log("PASS: build details and optional local download verification with all five results");
        window.webContents.setZoomFactor(1);
        for (const [width, height] of [[800, 436], [520, 320], [360, 360]]) {
          window.setContentSize(width, height);
          await new Promise(resolve => setTimeout(resolve, 120));
          const result = await window.webContents.executeJavaScript(`(() => {
            const title = document.querySelector('.titlebar').getBoundingClientRect();
            const search = document.querySelector('[aria-label="Search settings"]').getBoundingClientRect();
            const content = document.querySelector('.content');
            const viewport = content.getBoundingClientRect();
            const about = document.querySelector('.about-tab');
            content.scrollTop = 0;
            const top = about.getBoundingClientRect().top;
            const fits = content.scrollWidth <= content.clientWidth + 1 && about.scrollWidth <= about.clientWidth + 1;
            content.scrollTop = content.scrollHeight;
            const bottom = about.querySelector('.receipt code').getBoundingClientRect().bottom;
            return {
              title: title.top, below: search.top >= title.bottom, inside: search.bottom <= viewport.bottom && viewport.bottom <= innerHeight + 1,
              fits, reachable: top >= search.bottom && bottom <= viewport.bottom + 1
            };
          })()`);
          assert.ok(result.title >= 0 && result.below && result.inside && result.fits && result.reachable, `Settings fit at ${width} × ${height}: ${JSON.stringify(result)}`);
        }
        console.log("PASS: Vite-built Settings navigation, ten EQ bands, preset persistence and layout at 80% scale with the sandbox preload");
        clearTimeout(timeout);
        app.exit(0);
      } catch (error) {
        console.error(error);
        clearTimeout(timeout);
        app.exit(1);
      }
    })
    .catch(error => {
      console.error(error);
      app.exit(1);
    });
}
