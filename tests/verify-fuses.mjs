import assert from "node:assert/strict";
import { FuseState, FuseV1Options, FuseVersion, getCurrentFuseWire } from "@electron/fuses";

// Read the packaged executable, not Forge's intended configuration. For macOS
// getCurrentFuseWire accepts a .app path and opens its Electron Framework.
const binary = process.argv[2];
assert.ok(binary, "Pass a packaged Electron executable or macOS app bundle.");
const wire = await getCurrentFuseWire(binary);
assert.equal(wire.version, FuseVersion.V1, "Unexpected Electron fuse wire version");
const required = {
  RunAsNode: FuseState.DISABLE,
  EnableCookieEncryption: FuseState.ENABLE,
  EnableNodeOptionsEnvironmentVariable: FuseState.DISABLE,
  EnableNodeCliInspectArguments: FuseState.DISABLE,
  EnableEmbeddedAsarIntegrityValidation: FuseState.ENABLE,
  OnlyLoadAppFromAsar: FuseState.ENABLE
};
for (const [option, expected] of Object.entries(required)) {
  assert.equal(wire[FuseV1Options[option]], expected, `Unexpected Electron fuse: ${option}`);
}
console.log("PASS: packaged Electron binary has all required fuse settings");
