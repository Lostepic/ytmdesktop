import { lstat, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { readLocalText } from "./local-text";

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

export async function listPluginManifests(directory: string): Promise<Manifest[]> {
  const byId = new Map<string, Manifest | null>();
  try {
    await mkdir(directory, { recursive: true });
    if (!(await lstat(directory)).isDirectory()) return [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      try {
        const json = await readLocalText(join(directory, entry.name), maxBytes);
        if (json === null) continue;
        const manifest = parseManifest(json);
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
