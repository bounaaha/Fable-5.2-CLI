import { MODEL_PROFILES, DEFAULT_PROFILE_ID, type ModelProfile } from './model-profiles.js';

export function getProfile(id: string): ModelProfile | undefined {
  return MODEL_PROFILES.find((profile) => profile.id === id);
}

export function listProfiles(): ModelProfile[] {
  return [...MODEL_PROFILES];
}

export function listProfilesByFamily(): Record<ModelProfile['family'], ModelProfile[]> {
  const groups: Record<ModelProfile['family'], ModelProfile[]> = { Haiku: [], Sonnet: [], Opus: [] };
  for (const profile of MODEL_PROFILES) groups[profile.family].push(profile);
  return groups;
}

export function resolveProfile(arg: string): ModelProfile | undefined {
  const trimmed = arg.trim().toLowerCase();
  if (!trimmed) return undefined;
  // number selection
  const asNumber = Number(trimmed);
  if (Number.isInteger(asNumber) && asNumber >= 1 && asNumber <= MODEL_PROFILES.length) {
    return MODEL_PROFILES[asNumber - 1];
  }
  // family shortcut
  if (trimmed === 'haiku') return getProfile('claude-haiku-4.5');
  if (trimmed === 'sonnet') return getProfile('claude-sonnet-4.5');
  if (trimmed === 'opus') return getProfile('claude-opus-4.5');
  // id or display name
  return (
    getProfile(trimmed) ??
    MODEL_PROFILES.find((profile) => profile.displayName.toLowerCase() === trimmed)
  );
}

export { DEFAULT_PROFILE_ID };
export type { ModelProfile };
