# Development

Use Node.js 24.22 or newer and Corepack. The repository pins Yarn in `package.json`.

```sh
corepack enable
yarn install --immutable
yarn start
```

Run `yarn check` for TypeScript, lint, and formatting; `yarn test:unit` for app and integration logic; and `yarn test:ui` for Electron renderer tests. On headless Linux, run Electron tests with `xvfb-run --auto-servernum`.

Run `yarn package` to build the unpacked app and `yarn test:built` to verify compiled assets and sandboxed renderers. The shortcut `yarn release:check` runs the code checks, unit tests, packaging and built tests without publishing anything.

`yarn make --arch x64` builds Windows or Linux installers on the corresponding platform. On macOS, use `bash config/package-macos.sh arm64` or `bash config/package-macos.sh x64` to check the executable architecture, ad-hoc sign the app and archive it. Outputs go to `out/make`.

Pull request builds produce test artifacts for all four targets, not public updates. Version tags run the cross-platform [release workflow](../.github/workflows/publish.yml), which uses the matching [changelog](CHANGELOG.md) entry as release notes.

### Windows packaging checks

After `yarn make --arch x64`, run:

- `yarn test:windows-installer` (PowerShell 7): checks the feed's filename, size and hash, compares the files in the update package with the staged app, and checks the embedded feed and package without running Setup. Unsigned builds also have to match the locked Squirrel updater. For signed builds use `pwsh -File tests/windows-installer.ps1 -RequireSigning` to require the same valid signer on Setup and the app.
- `yarn test:windows-startup`: starts the unpacked app with a temporary profile and checks that both renderers load. It does not install the app or use the installed profile.

The Windows package keeps Electron's `LICENSE` and `LICENSES.chromium.html` beside the executable. The project's GPL text is in `resources/LICENSE`. These checks verify packaging and startup, not antivirus verdicts.

Two build-only adapters in `config/` handle older packaging APIs. `glob-compat` provides the callback interface for current glob matching. `installer-temp` uses Node 24's disposable directories in place of the deprecated cleanup dependency pulled in by `electron-winstaller` 5.4.4. Recheck these adapters when upgrading the makers.

### Releases

Only the tag workflow publishes releases. It checks the seven expected files and compares their SHA-256 digests and the checksum manifest with the draft before publishing. Retrying a published version updates its notes only. Use a new version and tag for any binary change.

The Electron entry point in `src/main/index.ts` separates installer callbacks from normal startup in `src/main/application.ts`. Vue windows and preloads live in `src/renderer`, shared types in `src/shared`, and build configuration in `config/vite`.
