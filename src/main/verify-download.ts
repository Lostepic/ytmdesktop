import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { basename } from "node:path";
import type { DownloadCheck } from "../shared/types";

const maxSize = 512 * 1024 * 1024;
const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const formats = [
  /^YTM\.Desktop-(\d{1,6}\.\d{1,6}\.\d{1,6})\.Setup\.exe$/,
  /^YTM\.Desktop-darwin-(?:x64|arm64)-(\d{1,6}\.\d{1,6}\.\d{1,6})\.zip$/,
  /^youtube-music-desktop-app_(\d{1,6}\.\d{1,6}\.\d{1,6})_amd64\.deb$/,
  /^youtube-music-desktop-app-(\d{1,6}\.\d{1,6}\.\d{1,6})-1\.x86_64\.rpm$/
];

// Hash exactly the selected regular file. Don't unpack, launch, or send it,
// and don't report a match if it was replaced or written during the check.
async function localDigest(path: string) {
  const file = await open(path, readFlags);
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || !before.size || before.size > BigInt(maxSize)) return;
    const unchanged = (stat: typeof before) =>
      stat.isFile() &&
      stat.dev === before.dev &&
      stat.ino === before.ino &&
      stat.size === before.size &&
      stat.ctimeNs === before.ctimeNs &&
      stat.mtimeNs === before.mtimeNs;
    // Windows has no O_NOFOLLOW. Confirm the selected entry is the open file before reading any bytes.
    if (!unchanged(await lstat(path, { bigint: true }))) return;
    const size = Number(before.size);
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(256 * 1024);
    for (let remaining = size; remaining > 0;) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, remaining));
      if (!bytesRead) return;
      hash.update(buffer.subarray(0, bytesRead));
      remaining -= bytesRead;
    }
    if (unchanged(await file.stat({ bigint: true })) && unchanged(await lstat(path, { bigint: true }))) return { sha256: hash.digest("hex"), size };
  } finally {
    await file.close();
  }
}

export async function verifyDownload(path: string, repository: string): Promise<DownloadCheck> {
  // GitHub converts spaces in Forge output names to dots on upload.
  const name = basename(path).replaceAll(" ", ".");
  const version = formats.map(pattern => pattern.exec(name)?.[1]).find(Boolean);
  if (!version) return { status: "unsupported" };
  try {
    const response = await fetch(`https://api.github.com/repos/${repository}/releases/tags/v${version}`, {
      headers: { "Accept": "application/vnd.github+json", "User-Agent": "YTM-Desktop" },
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(12_000)
    });
    if (!response.ok) return { status: "unavailable" };
    const release = await response.json();
    if (release.tag_name !== "v" + version || release.draft !== false || release.prerelease !== false || !Array.isArray(release.assets))
      return { status: "unavailable" };
    const matches = release.assets.filter((asset: { name: string }) => asset.name === name);
    const [asset] = matches;
    if (matches.length !== 1 || !/^sha256:[0-9a-f]{64}$/.test(asset.digest) || !Number.isSafeInteger(asset.size) || asset.size <= 0)
      return { status: "unavailable" };
    const local = await localDigest(path);
    if (!local) return { status: "unsupported" };
    const match = asset.size === local.size && asset.digest === "sha256:" + local.sha256;
    return { status: match ? "match" : "mismatch", name, sha256: local.sha256 };
  } catch {
    return { status: "unavailable" };
  }
}
