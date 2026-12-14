// Legacy installer dependencies call glob(pattern, options, callback).
// Keep their API while delegating matching and ignore handling to current glob.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- installer tools call the synchronous CommonJS API.
const modern = require("glob-modern");
function optionsFor(options) {
  return { windowsPathsNoEscape: process.platform === "win32", ...options };
}
function glob(pattern, options, callback) {
  if (typeof options === "function") return glob(pattern, {}, options);
  const result = modern.glob(pattern, optionsFor(options));
  if (!callback) return result;
  result.then(matches => callback(null, matches), callback);
}
module.exports = Object.assign(glob, {
  glob,
  sync: (pattern, options) => modern.globSync(pattern, optionsFor(options)),
  hasMagic: (pattern, options) => modern.hasMagic(pattern, { magicalBraces: true, ...optionsFor(options) })
});
