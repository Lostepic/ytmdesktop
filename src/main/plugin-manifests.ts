import { constants } from "node:fs";
import { lstat, mkdir, open, readdir } from "node:fs/promises";
import { join } from "node:path";

const maxBytes = 64 * 1024;
const allowed = new Set(["player.read", "player.control", "nowPlaying.read", "network.sponsorblock", "network.listenbrainz"]);
type Manifest = { id: string; name: string; permissions: string[] };

function parseManifest(json: string): Manifest | null {
  const { id, name, permissions } = JSON.parse(json) ?? {};
  if (typeof id !== "string" || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(id)) return null;
  // Settings indexes the permission grants by plugin ID on a plain object.
  if (Object.hasOwn(Object.prototype, id) || id === "prototype") return null;
  if (typeof name !== "string" || !name.trim() || name.length > 128 || /[\p{Cc}\p{Bidi_Control}]/u.test(name)) return null;
  if (!Array.isArray(permissions) || !permissions.every(permission => allowed.has(permission))) return null;
  return { id, name: name.trim(), permissions: [...new Set<string>(permissions)] };
}

async function readManifest(path: string): Promise<Manifest | null> {
  const before = await lstat(path);
  if (!before.isFile() || before.size > maxBytes) return null;
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await file.stat();
    if (!info.isFile() || info.dev !== before.dev || info.ino !== before.ino || info.size > maxBytes) return null;
    // Never use an unbounded read, even if the file grows after the size check.
    const buffer = Buffer.alloc(info.size + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return bytesRead === info.size ? parseManifest(buffer.toString("utf8", 0, bytesRead)) : null;
  } finally {
    await file.close();
  }
}

export async function listPluginManifests(directory: string): Promise<Manifest[]> {
  const byId = new Map<string, Manifest | null>();
  try {
    await mkdir(directory, { recursive: true });
    if (!(await lstat(directory)).isDirectory()) return [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      try {
        const manifest = await readManifest(join(directory, entry.name));
        // Ambiguous IDs must not share the same permission grants.
        if (manifest) byId.set(manifest.id, byId.has(manifest.id) ? null : manifest);
      } catch {
        // Invalid, inaccessible or concurrently removed files do not hide valid neighbors.
      }
    }
  } catch {
    // The plugins directory is optional; Settings must still open if unavailable.
    return [];
  }
  return [...byId.values()].filter(manifest => manifest !== null);
}
