// Only electron-winstaller 5.4.4 uses this adapter. Its temp-utils module calls
// track() and promisifies mkdir("si-"). Keep cleanup scoped to folders we create.
/* eslint-disable @typescript-eslint/no-require-imports -- loaded synchronously by the CommonJS installer */
const { mkdtempDisposableSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

let tracking = false;
exports.track = () => {
  tracking = true;
};
exports.mkdir = (prefix, done) => {
  if (!tracking || prefix !== "si-") return done(new Error("Unexpected installer temporary directory request"));
  let directory;
  try {
    directory = mkdtempDisposableSync(join(tmpdir(), prefix));
  } catch (error) {
    return done(error);
  }
  process.once("exit", () => directory.remove());
  done(null, directory.path);
};
