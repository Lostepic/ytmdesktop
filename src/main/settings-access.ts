import { normalizeEqualizerSettings } from "../shared/audio";
import type { SettingsSnapshot, StoreSchema } from "../shared/store/schema";

// Keep credentials, playback history and internal state out of both IPC reads and change events.
export function settingsSnapshot({ general, appearance, playback, shortcuts, integrations }: Readonly<StoreSchema>): SettingsSnapshot {
  const { listenBrainzToken, ...visible } = integrations;
  delete visible.companionServerAuthTokens;
  return { general, appearance, playback, shortcuts, integrations: { ...visible, hasListenBrainzToken: !!listenBrainzToken } };
}

export const individualSettings = new Set(["playback.equalizer", "appearance.customCSSPath", "integrations.pluginPermissionGrants"]);

// Merge only visible fields against current main-process data. An older settings
// window must never write back its copy of the pairing list or service token.
export function mergeSettings(current: StoreSchema, defaults: StoreSchema, changes: Partial<SettingsSnapshot>): Partial<StoreSchema> {
  const allowed = settingsSnapshot(defaults);
  const sections = [];
  for (const [key, values] of Object.entries(changes)) {
    if (!Object.hasOwn(allowed, key) || !values || typeof values !== "object" || Array.isArray(values)) continue;
    const fields = allowed[key as keyof SettingsSnapshot];
    const next: Record<string, unknown> = { ...current[key as keyof SettingsSnapshot] };
    for (const [field, input] of Object.entries(values)) {
      if (field === "hasListenBrainzToken" || !Object.hasOwn(fields, field)) continue;
      const setting = key + "." + field;
      if (setting === "playback.equalizer") next[field] = normalizeEqualizerSettings(input);
      else if (!individualSettings.has(setting) && typeof input === typeof (fields as Record<string, unknown>)[field]) next[field] = input;
    }
    sections.push([key, next]);
  }
  return Object.fromEntries(sections);
}
