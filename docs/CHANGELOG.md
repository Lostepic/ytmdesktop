# Changelog

## 3.5.8 — Playback recovery, ad controls and download verification

- Rework **Settings → About** for smaller screens. Show the Electron version, platform, architecture and source revision alongside updates. Check a Windows installer, macOS archive or Linux package against the corresponding GitHub release without uploading the file.
- Resume the saved position only on the intended track after a pre-roll. Handle late metadata and replacement players without stale controls, and consolidate settings reads, event listeners and repeated menu refreshes.
- Check packaged runtime protections on all targets, compare the application archive across builds and require GitHub build provenance for new releases. Verify the Windows installer payload, both Linux packages and the extracted macOS archives before publishing.
- Add optional, app-only filtering of known ad requests in **Settings → Playback → Ad controls**. Blocking is off by default.
- Automatically mute detected ads and press YouTube Music’s Skip button when available. Both fallbacks are independently switchable, default to on and work when the video is hidden. Music keeps its volume and mute settings.
- Show **Ad** or **Ad muted** on the Echo Show 5 and other small displays. Keep ad progress out of the saved song position and SponsorBlock segment checks.
- Include the production and development dependency updates from #109–#112, including Electron 45.8.2 and Fastify 5.12.10.

Windows Setup is unsigned. A matching hash or GitHub attestation verifies the download's identity, not its safety. Do not run a download flagged by security software.

## 3.5.7 — Installer, updates and desktop reliability

- Show update progress in **Settings → About** even after reopening the window. Retry failed checks or downloads and open the latest GitHub release directly when manual updates are needed.
- Load desktop and Settings status in a single snapshot per window. Handle conflicting keyboard shortcuts consistently and ignore commands while the player is unavailable.
- Keep Stream Deck pairings intact if secure storage is temporarily unavailable. Removing a device only revokes the selected pairing, even if a new connection was approved while Settings was open.
- Give code requests and approvals separate short retry limits. Reopening pairing starts a fresh session and cancels outstanding approvals.
- Keep saved ListenBrainz credentials and companion token hashes in the main process. Settings can replace or remove a token without displaying it again.
- Read local plugin manifests only when opening Integrations. Skip oversized or invalid files, duplicate IDs and unknown permissions.
- Limit player controls and custom styling to the music site. Keep sign-in URLs out of diagnostic logs and let manual player recovery work after automatic retries stop.
- Separate Windows setup and shortcut maintenance from normal startup. Prevent unpacked previews from changing the installed app's protocol handler or starting its updater.
- Include the app licence and Chromium notices in the Windows installer. Check the contents of the app package, installer and update feed before publishing.
- Verify the Intel and Apple Silicon executable architectures before creating macOS archives. CI now provides the same package formats as the release workflow.
- Update Fastify, TypeBox and packaging tools. Remove the archived Squirrel startup helper and unused build plugins.
- Verify the expected release files and their SHA-256 checksums against the GitHub draft. A later rebuild cannot replace or add files on a published release.

## 3.5.6 — Long queues and companion reliability

- Browse earlier and later tracks directly in Small Display **Up Next**. Each page renders at most 60 entries and keeps the original queue positions, including automix tracks.
- Stop copying and rebuilding an unchanged playlist when volume, mute, like or ad state changes.
- Issue Stream Deck pairing codes immediately instead of waiting for a timer. Codes remain single-use, expire after a minute, and still require approval.
- Report an unavailable player to companion clients during recovery and stop waiting on interrupted playlist requests. Reject fractional queue positions.
- Update Electron to 45.7.0, Vue to 3.5.47 and Vite to 8.4.2, and refresh compatible tooling.
- Update Engine.IO, its WebSocket dependencies, minimatch, and archive packaging tools. Legacy installer callers now use current glob matching through a callback adapter.
- Check the Windows update feed against its package before publishing, and include a SHA256SUMS file for verifying downloads. Checksums are not a publisher signature.

## 3.5.5 — Security and reliability hardening

- Remove Last.fm scrobbling and the Last.fm API credentials that were built into the app. Existing installs drop their stored Last.fm settings and session on first launch. ListenBrainz scrobbling is unchanged.
- Fix a crash that any local program, or a website open in a browser, could trigger while the companion server was enabled: a realtime connection with a malformed token is now refused instead of ending the app.
- Refuse companion WebSocket connections from websites and requests that reach the server under a foreign host name (DNS rebinding). Stream Deck and other local clients are unaffected; the CORS wildcard setting still opts in to browser clients.
- Stop sharing integration credentials with the YouTube Music view. It now receives only the playback, appearance, shortcut and restore settings it uses.
- Ignore malformed player data from the YouTube Music page instead of crashing, and keep tray and permission handling safe while the music view is restarting.
- Validate video and playlist identifiers sent through the companion API, include the digit 9 in pairing codes, and pass the pairing app name to the approval window in an encoded form.
- Apply custom CSS changes one at a time and debounce file saves so repeated edits cannot leave an old style sheet behind.
- Keep settings in memory instead of re-reading the settings file several times a second during playback, verify companion tokens without decrypting them on every request, and update the start-on-boot registration only when that setting changes.
- Add a content security policy to the app's own windows and limit notification artwork downloads to YouTube's image hosts, with a size and time limit.
- Run dependency install scripts only for the two packages that need them, wait three days before adopting newly published dependency versions, and give release builds read-only repository access until the final publish step.
- Publish releases as drafts until every download is uploaded, and never replace installers on a published release when a release build is re-run.
- Support optional Windows code signing: release builds are signed when a WINDOWS_CERTIFICATE secret is configured and are unchanged otherwise.
- Update cross-spawn, used by ESLint and the Electron packaging tools, to 7.1.2 for the critical Windows command-injection advisory [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m). The app itself does not ship it.

## 3.5.4 — Build tooling maintenance

- Update the Vite build tool from 8.3.8 to 8.4.0 via [Dependabot PR #96](https://github.com/Lostepic/ytmdesktop/pull/96). This does not change the Electron runtime or add player features.
- Rebuild the Windows, macOS (Intel and Apple Silicon), and Linux downloads, including the Windows automatic-update feed.
- Show the screenshot gallery directly on the project homepage, with quick setup notes for Echo Show 5 and Stream Deck.

## 3.5.3 — Settings fit on small displays

- Keep Settings inside the player display's usable area, including the Echo Show 5 through spacedesk. Opening Settings no longer places the title bar above the screen.
- Keep Settings content scrollable on short displays and use horizontal section navigation on narrow windows.
- Add regression tests for small work areas and the packaged Settings layout.
- Shorten the README, link the user guide and development documentation, and clarify the existing GPL-3.0-only license and upstream credits.

## 3.5.2 — Echo Show 5 and small-display playback

- Add **Small Display mode** for the Echo Show 5 via spacedesk on Windows and other compact displays. Open it with the tablet button or in **Settings → Appearance**; the display picker moves the app to the desired screen.
- Replace the desktop browse chrome in this mode with a top search field and bottom Home, Explore, Library, Now playing, and Play/Pause controls. Search and browse without stopping the current track.
- Give songs larger touch targets and support vertical scrolling and sideways swipes across album rows without an accidental click on release.
- Use stacked artwork and playback controls on narrow portrait screens and a side-by-side layout on short, wide screens. **Up Next** opens at the current track with large rows and page controls.
- Fix the first **Play** press on a remembered track after launch. Playback still starts paused if configured; no new track selection is needed.
- Keep the existing sign-in, settings, and renderer protections. Deduplicate player snapshots, send queue updates only while the queue is open, and coalesce web-view resize updates. Add packaged Windows startup coverage alongside the sandboxed player and touch-layout tests.
- Update [Electron to 45.5.0](https://releases.electronjs.org/release/v45.5.0), TypeScript ESLint to 8.74.0, and Node.js 24 types to 24.19.4. Keep TypeScript at 6.0.3 because the current lint parser does not support TypeScript 7.

## 3.4.2 — Dependency maintenance

- Update Electron from 45.3.3 to 45.4.1, including upstream engine fixes. See the [Electron release notes](https://github.com/electron/electron/releases/tag/v45.4.1).
- Update Vue to 3.5.46, Fastify error helpers to 4.3.0 and rate limiting to 11.3.0 without changing companion authentication or command formats.
- Update TypeScript ESLint to 8.73.0 and lint-staged to 17.6.2. Raise the declared esbuild and Node.js type minimums to the already-resolved 0.28.2 and 24.19.2 versions; keep types aligned with the Node.js 24 runtime.
- Update the Corepack-selected Yarn release to 4.19.0 and verify immutable installation with the refreshed lockfile.
- Remove the temporary lint-tool minimatch override: the updated parser depends on the patched major directly. Retain the typed-project discovery regression test and strict audit gates without exclusions.
- Refresh compatible transitive dependencies, including engine.io 6.6.12, fast-json-stringify 7.3.9, find-my-way 9.10.2, minimatch 11.0.9 and undici 8.13.1. Deduplicate Fastify, Vue compiler/shared and TypeScript ESLint dependency copies.
- Keep TypeScript on 6.0.3 because the current lint parser's supported peer range excludes TypeScript 7. Verify GitHub Actions references remain on current supported releases.
- Preserve the EQ, Stream Deck, Discord, settings and export behavior with the existing native and built-app regression suites. Rebuild Windows, Linux, Intel Mac and native Apple Silicon downloads and the Windows automatic-update feed.

## 3.4.1 — Equalizer activation reliability

- Retry a browser-blocked AudioContext directly on player mouse, touch or keyboard interaction. A pending pre-gesture resume request no longer prevents EQ activation when opening the player with a saved curve.
- Run the native EQ regression suite with both autoplay allowed and document-user-activation required, including a real browser input event. Confirm blocked contexts never capture a media element before activation.
- Include all 3.4.0 EQ, advisory, companion, Discord and export improvements; rebuild every platform and the Windows automatic-update feed.

## 3.4.0 — Equalizer and integration efficiency

- Add an optional native Web Audio ten-band equalizer (31 Hz–16 kHz), four presets, ±12 dB band gains, preamp, bypass and processing status in Settings → Playback. Persist changes on slider release rather than every input event.
- Keep default off/initial flat playback free of audio contexts and media observers. Use native DSP nodes without per-sample JavaScript, forced resampling or output-device changes. Reuse media sources safely across player replacement and bypass; avoid known protected or unsafe cross-origin sources.
- Measure the combined filter response for automatic headroom, with smoothing and a margin to reduce clipping risk. EQ changes tone, not source bitrate; document YouTube's own quality settings and Web Audio bypass limitations accurately.
- Add a Discord activity headline selector for app name, artist or song title, preserving artist as the default. Addresses upstream [#1857](https://github.com/ytmdesktop/ytmdesktop/issues/1857).
- Include `thumbnailUrl` and `thumbnails` in companion playlist replies when artwork is supplied by YouTube; use empty values when absent rather than requesting credentials or inventing artwork. Addresses upstream [#1782](https://github.com/ytmdesktop/ytmdesktop/issues/1782).
- Resolve successful playlist requests immediately and clear their timeout/listener; ignore replies from other renderer senders.
- Avoid unchanged now-playing writes and overlapping exports, create the export directory only as needed, retry failed writes and atomically replace text/JSON files. `updatedAt` now means the last changed export, not a heartbeat.
- Fix the remaining moderate lint-tool minimatch advisory with a scoped patched dependency. Verify typed-parser project discovery; the full recursive runtime/build audit has no findings or exclusions. Raise CI audit gates to moderate severity.
- Add native Electron EQ routing/headroom/source-reuse tests, built Settings EQ persistence/layout checks at 80% scale, companion artwork/cleanup tests, Discord headline coverage and export concurrency/retry tests.
- Rebuild Windows, Linux, Intel Mac and native Apple Silicon downloads with the Windows automatic-update feed.

## 3.3.0 — Runtime and toolchain upgrade

- Incorporate the pending production/development Dependabot PRs and unreleased merged updates, including Fastify 5.12.8, Vue 3.5.45, Fastify CORS 11.4.3, rate-limit 11.2.2, Material Symbols 0.49.0 and current compatible transitive dependencies.
- Upgrade Electron to 45.3.3 (Chromium 156, Node.js 24.22.3), Forge to 8.0.1, fuses to 2.1.3, Vite to 8.3.8 and the Vue plugin to 6.0.11. Migrate main/preload entry points to `.cjs` and renderer chunk configuration to Rolldown.
- Upgrade Conf to 16 and migrate companion schemas to TypeBox 1.4.7/provider 6.3.0 without changing authentication or command formats.
- Register companion realtime listeners and asynchronous shutdown hooks during plugin setup rather than adding hooks after Fastify is ready.
- Migrate ESLint to 10.15 with flat configuration, Vue linting 10.12.1, import-x 4.18.1 and TypeScript ESLint 8.72.2. Upgrade Prettier to 3.10.1 and lint-staged to 17.6.1; remove the legacy ESLint configuration and ts-node dependency.
- Upgrade Yarn to 4.18.1 and build/CI Node.js to 24. TypeScript 6.0.3 is the newest compatible compiler line for the current lint tooling; TypeScript 7 is excluded by its peer support range.
- Fix the volume-ratio descriptor assignment leaking globals, remove per-read logging and delete an unused player helper.
- Add tests for saved settings and credentials, authenticated companion commands, volume-ratio behavior, compiled output paths, the actual sandboxed Vite preload and built Settings navigation at 80% scale on all four build targets.
- Remove the obsolete ZIP-extractor and brace-expansion overrides. The old unpatched braces dependency is gone, so high/critical audits now run without exceptions. Production audits have no findings; one moderate minimatch advisory remains in lint tooling.
- Rebuild Windows, Linux, Intel Mac and native Apple Silicon Mac downloads and the Windows automatic-update feed.

## 3.2.8 — Discord recovery and integration reliability

- Incorporate the pending Dependabot updates, using Electron 44.9.3, Vite 6.4.5, TypeScript ESLint 8.72.1, Material Symbols 0.48.2 and fast-uri 3.1.9. The newer patch releases supersede the older overlapping Electron, lint-tool and icon updates.
- Update the Electron download tool's undici dependency to 7.30.1 to resolve the new high-severity advisories that blocked dependency PR builds.
- Reconnect Discord Rich Presence automatically for as long as the integration is enabled, with one pending retry and a backoff capped at 60 seconds. Restore the current track on reconnect. Addresses upstream [#1838](https://github.com/ytmdesktop/ytmdesktop/issues/1838).
- Add **Settings → Integrations → Show Discord playback button** so the activity's playback button can be hidden without disabling Rich Presence. Addresses upstream [#1851](https://github.com/ytmdesktop/ytmdesktop/issues/1851).
- Correct Discord IPC heartbeat delivery, handle fragmented and combined frames, bound incoming frame sizes, and cancel outstanding connection attempts when disabling the integration.
- Clear paused Discord activity after 30 seconds even when playback-state updates continue; avoid repeated clear messages, redundant pause timers and error-level logging when Discord simply is not running.
- Show Settings after its document loads if the first-paint event never arrives, and restore hidden or minimized Settings windows when reopening. Addresses upstream [#1840](https://github.com/ytmdesktop/ytmdesktop/issues/1840).
- Add regression tests for Discord retries beyond the old limit, heartbeat replies, stream framing, cancellation, button visibility, pause cleanup and Settings restoration.
- Rebuild Windows, Linux, Intel Mac and native Apple Silicon Mac packages and the Windows automatic-update feed. Production audits remain strict; the existing build-only unpatched braces advisory remains the sole high-severity audit exception.

## 3.2.7 — Playback history and desktop reliability

- Merge the October production and development Dependabot updates, including Electron 44.7.2, Fastify 5.12.7, Vue 3.5.44, Vite 6.4.4, TypeScript ESLint 8.71.2, Prettier 3.9.10 and source-map-js 1.2.2.
- Scrobble repeated tracks correctly in Last.fm and ListenBrainz. Count observed listening time rather than paused time or seek position, handle missing queues, and replace the unbounded ListenBrainz video-ID history with one active play. Addresses upstream [#1835](https://github.com/ytmdesktop/ytmdesktop/issues/1835).
- Restore saved windows inside the current monitor work area after display or resolution changes, including displays with negative coordinates. Addresses upstream [#1282](https://github.com/ytmdesktop/ytmdesktop/issues/1282).
- Add Ctrl+W on Windows/Linux and Cmd+W on macOS to close the player using the configured close-to-tray behavior. Addresses upstream [#1802](https://github.com/ytmdesktop/ytmdesktop/issues/1802).
- Cancel obsolete SponsorBlock requests, reject late results for previous tracks, and apply category changes immediately to the current track.
- Update http-cache-semantics to 4.3.0 and remove its audit exception. Audit production dependencies without exceptions; the build audit temporarily ignores only the existing unpatched braces advisory, rather than all advisories for that package.
- Raise brace-expansion security minimums to 1.1.21, 2.1.7 and 5.0.12 to include the newer CPU-exhaustion fixes while allowing compatible patch updates.
- Add regression checks for scrobbling, monitor recovery, keyboard shortcuts and SponsorBlock response races. Verify release tags match the packaged version, build the requested tag on manual reruns, and publish release notes directly from this changelog.
- Publish Windows, Linux, Intel Mac and native Apple Silicon Mac packages with the Windows update feed.

## 3.2.6 — Dependency and security maintenance

- Update fast-uri to 3.1.8 and Electron's undici dependency to 7.30.0, including their published security fixes.
- Update Socket.IO to 4.8.4 and engine.io to 6.6.11, resolving the protocol-mismatch denial-of-service advisory and including upstream reliability fixes.
- Retain Electron 44.4.5 and refresh Node.js types and TypeScript ESLint to 22.20.5 and 8.71.0. The previously listed Electron 44.5.1 update was not present in the packaged version.
- Pin patched brace-expansion releases across the 1.x, 2.x and 5.x dependency ranges.
- Keep the recursive runtime/build audit and temporarily exclude `braces` and `http-cache-semantics`, whose current high-severity advisories have no patched upstream release yet.
- Rebuild Windows, Linux, Intel Mac and Apple Silicon Mac packages; installed Windows copies receive the update through the automatic-update feed.

## 3.2.5 — Dependency maintenance

- Update Electron from 44.4.2 to 44.4.5 and Material Symbols from 0.47.4 to 0.47.5.
- Update the TypeScript ESLint parser/plugin to 8.70.1 and Prettier to 3.9.9.
- Include both Dependabot updates merged on September 28, retaining the Stream Deck compatibility and build-dependency security fixes from 3.2.4.
- Rebuild Windows, Linux, Intel Mac and Apple Silicon Mac downloads, including the Windows automatic-update feed.

## 3.2.4 — Stream Deck and player compatibility

- Restore Stream Deck commands after YouTube Music moved player state from custom elements to their internal controllers.
- Resolve the current player/controller for playback, volume, seek, shuffle, likes, track metadata, playlist requests and sleep-timer controls, retaining compatibility with older layouts.
- Add Electron regression tests that send real renderer IPC commands across direct, `inst` and `polymerController` layouts, including startup queueing and player API replacement.
- Suppress the overlapping start-playback hint when restoring a direct watch URL as well as when navigating to a saved track, without hiding shared menus.
- Include the seven dependency updates merged since 3.2.3: Electron 44.4.2, Fastify 5.12.5, Material Symbols, Prettier and compatible transitive/security updates.
- Correct the Windows installer icon URL to use the maintained main branch.
- Harden build dependencies with patched `tar` and `tmp` resolutions and Electron's maintained ZIP extractor; the full recursive security audit now has no findings (excluding deprecation notices).
- Gate pull requests on high/critical security findings in runtime and build dependencies, in addition to existing quality and platform packaging checks.

## 3.2.3 — Restore menus after session recovery

- Fix three-dot menus and dialogs appearing to do nothing after restoring a song: the playback hint could hide YouTube Music's shared popup container.
- Hide only the restored-playback hint, preserving popup layout and animations, and restore its styling if YouTube reuses it for another message.
- Replace repeated whole-page text scans with searches limited to hint renderers.
- Add Chromium regression checks for popup visibility, animation and hint reuse to pull-request validation.

## 3.2.2 — Windows update reliability

- Read Squirrel update metadata from GitHub's stable latest-release download URL without consuming the unauthenticated Releases API quota.
- Report update-check failures separately from the valid already-current result.
- Preserve automatic download and restart-to-install behaviour for installed Windows builds.

## 3.2.1 — Transitive dependency hardening

- Update Fastify's JSON serializer compiler so the obsolete serializer and vulnerable `fast-uri` 2.x tree are removed.
- Update Socket.IO's adapter and shared WebSocket implementation to their patched compatible releases.
- Refresh AJV and all remaining compatible URI parsing resolutions.
- Confirm the recursive production dependency audit completes with zero findings.

## 3.2.0 — Runtime, startup, and recovery

- Move to the supported Electron 44 runtime and refresh compatible production, development, and security-patched transitive dependencies.
- Load Settings state concurrently to reduce startup latency and the chance of a partially initialized window.
- Deduplicate update checks, correct update-status delivery, and disable Squirrel updates in unpackaged test builds.
- Batch unchanged playback-state persistence to reduce disk writes and renderer notifications.
- Protect state broadcasts and crash recovery from destroyed renderer processes.
- Recover cleanly from companion-server startup failures and remove stale listeners when it stops.
- Prevent Discord Rich Presence debounce stalls and handle missing artwork safely.
- Keep Dependabot patch and minor updates automatic after all required quality, security, and cross-platform package checks pass.

## 3.1.6 — Repository access

- Add a direct GitHub repository button to Settings → About.
- Open the maintained repository safely in the system browser through the isolated Electron bridge.
- Revalidate Dependabot, dependency review, CodeQL, and cross-platform pull-request checks.

## 3.1.5 — Stream Deck control reliability

- Register remote-control commands before optional YouTube Music interface enhancements can run.
- Queue early Stream Deck commands until the player API is ready, then replay them in order.
- Isolate optional interface hooks so a changed YouTube Music selector cannot disable playback controls.
- Refresh compatible production dependencies and security-patched transitive dependencies.

## 3.1.4 — Faster startup and navigation

- Start YouTube Music immediately instead of blocking it behind the release-feed update check.
- Display the embedded player as soon as its DOM is ready while integrations continue initializing.
- Run independent player hooks and settings reads concurrently.
- Apply the visual shell earlier to avoid exposing an unstyled page during startup.
- Remove high-volume renderer and Electron event forwarding from production navigation paths.
- Refresh the compatible Material Symbols and Vue TypeScript tooling dependencies.

## 3.1.3 — macOS bundle integrity

- Re-sign the completed macOS application after Electron fuses are applied.
- Strictly verify both Intel and Apple Silicon bundle signatures before publishing.
- Create the release ZIP from the verified final application bundle while preserving macOS resource metadata.

## 3.1.2 — Native Apple Silicon support

- Add a native macOS ARM64 package for M-series Macs instead of requiring Rosetta.
- Keep a separate macOS x64 archive for Intel hardware.
- Validate Intel and Apple Silicon packages independently in pull requests and release builds.
- Document the correct architecture-specific download names and unsigned macOS launch behavior.

## 3.1.1 — Runtime maintenance

- Update Electron from 40.8.5 to 40.10.6 after full Windows, macOS, and Linux packaging validation.
- Refresh compatible development dependencies discovered during the final 3.1 stabilization pass.
- Document GitHub Release assets versus the intentionally unused GitHub Packages registry.
- Defer incompatible major toolchain updates and prevent Dependabot from reopening them automatically.

## 3.1.0 — Dependency and release hardening

- Upgrade compatible production and development dependencies, including security fixes for `engine.io` and `js-yaml`.
- Add grouped Dependabot updates with guarded automatic merging for safe patch and minor releases.
- Add required cross-platform packaging, CodeQL, dependency-review, ownership, and pull-request checks.
- Preserve companion server and Stream Deck compatibility across the Conf and Fastify dependency upgrades.
- Establish `main` as the protected stable release branch and keep tag-based Windows, macOS, and Linux publishing.

## 3.0.9 — Stream Deck authorization compatibility

- Allow the official Stream Deck connector's action and property inspector to retry pairing without being blocked by a shared HTTP rate limit.
- Retain the explicit five-minute pairing gate, one-time authorization codes, user approval prompt, expiry, and concurrent-window cap.
- Verify the official connector can authorize and establish its live Socket.IO connection end to end.

## 3.0.8 — Settings controls and project showcase

- Keep open dropdown menus above adjacent switches and sliders, with aligned fixed-width control columns.
- Add an organized screenshot gallery covering the player, now-playing view, integrations, playback, shortcuts, and companion management.

## 3.0.7 — Companion credential stability

- Merge batched settings against current main-process state so stale settings windows cannot overwrite companion credentials.
- Refresh active companion sessions only when authorization tokens actually change.
- Restrict the local companion API listener to `127.0.0.1`.

## 3.0.6 — Settings bridge correction

- Expose batched settings persistence through Electron’s isolated preload bridge so interface scale and every other setting can be changed without crashing the Settings view.

## 3.0.5 — Popup positioning correction

- Remove globally reparented YouTube tooltips whose stale coordinates could leave the “Start playback” hint over the navigation rail.

## 3.0.4 — Runtime and interface optimization

- Batch settings changes into one validated IPC operation and persistent-store update.
- Avoid repeated secure-token refreshes caused by unrelated settings changes.
- Cache Windows taskbar artwork and update controls only when playback state changes.
- Skip unchanged memory-store notifications and unnecessary companion serialization.
- Reduce now-playing export writes while preserving one-second JSON updates.
- Correct compact-width chip clipping, player control spacing, and misplaced tooltips.

## 3.0.3 — Deterministic update checks

- Resolve the exact latest tag from the fork's GitHub Releases API before giving Squirrel its version-specific feed.
- Validate release tags and apply timeouts before update metadata is accepted.

## 3.0.2 — Update reliability

- Switched Windows updates to the fork's direct latest-release feed, avoiding stale proxy caches.

## 3.0.1 — Repository and release polish

- Replaced the inherited README with accurate feature, package, privacy, updater, and development documentation.
- Added live release, build, download, Electron, and license status badges.
- Fixed update and publisher ownership permanently to `Lostepic/ytmdesktop`.
- Removed the stale upstream contributor generator, outdated screenshot, and unnecessary third-party auto-merge workflow.
- Removed editor-specific configuration, a redundant font, and a duplicate Windows tray icon.
- Reworked bug and feature request forms.
- Documented why each remaining platform-specific icon and build file is required.

## 3.0.0 — Initial maintained release

- Rebuilt the desktop shell around current Electron and Vue tooling.
- Modernized the player, title bar, loading states, settings, and navigation.
- Added Midnight, OLED, Ocean, and Violet themes.
- Added compact always-on-top mini-player mode and settings search.
- Improved playback stability, background scheduling, session restoration, and source-quality guidance.
- Added SponsorBlock controls and ListenBrainz scrobbling.
- Added local now-playing JSON/text exports for OBS and Stream Deck.
- Added a permission-gated declarative plugin manager.
- Added optional, completely local performance telemetry.
- Expanded companion API and global shortcut support.
- Replaced deprecated Electron APIs and tightened IPC, navigation, storage, and authorization handling.
- Added automated quality checks and Windows, macOS, and Linux release builds.
