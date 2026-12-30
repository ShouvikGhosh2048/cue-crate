import type { CueMode, RoundState } from '../types/crate';

const ACTIVE_CRATE_KEY = 'cuecrate:v1:activeCrateId';
const ROUND_KEY_PREFIX = 'cuecrate:v1:round:';
const BAG_KEY_PREFIX = 'cuecrate:v1:bag:';
const PREF_KEY_PREFIX = 'cuecrate:v1:pref:';

export interface CratePlayPrefs {
  cueMode: CueMode;
  selectedTags: string[];
}

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota / private mode errors for non-critical prefs
  }
}

function safeRemove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore
  }
}

export function loadActiveCrateId(): string | null {
  return safeGet(ACTIVE_CRATE_KEY);
}

export function saveActiveCrateId(crateId: string): void {
  safeSet(ACTIVE_CRATE_KEY, crateId);
}

export function loadPersistedRound(crateId: string): RoundState | null {
  const raw = safeGet(`${ROUND_KEY_PREFIX}${crateId}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as RoundState;
    if (
      parsed &&
      parsed.crateId === crateId &&
      typeof parsed.trackId === 'string' &&
      Array.isArray(parsed.guesses) &&
      Array.isArray(parsed.effectiveSteps) &&
      parsed.effectiveSteps.length === 6
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function savePersistedRound(round: RoundState): void {
  safeSet(`${ROUND_KEY_PREFIX}${round.crateId}`, JSON.stringify(round));
}

export function clearPersistedRound(crateId: string): void {
  safeRemove(`${ROUND_KEY_PREFIX}${crateId}`);
}

function makeBagKey(crateId: string, selectedTags: readonly string[]): string {
  const tagSig = [...selectedTags]
    .map((t) => t.trim().toLowerCase())
    .sort();
  return `${BAG_KEY_PREFIX}${crateId}::${JSON.stringify(tagSig)}`;
}

export function loadShuffleBag(crateId: string, selectedTags: readonly string[]): string[] {
  const raw = safeGet(makeBagKey(crateId, selectedTags));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function saveShuffleBag(
  crateId: string,
  selectedTags: readonly string[],
  bag: readonly string[],
): void {
  safeSet(makeBagKey(crateId, selectedTags), JSON.stringify(bag));
}

export function loadCratePrefs(crateId: string, defaultCueMode: CueMode): CratePlayPrefs {
  const raw = safeGet(`${PREF_KEY_PREFIX}${crateId}`);
  if (!raw) {
    return { cueMode: defaultCueMode, selectedTags: [] };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<CratePlayPrefs>;
    const cueMode: CueMode =
      parsed.cueMode === 'intro' || parsed.cueMode === 'custom' || parsed.cueMode === 'random'
        ? parsed.cueMode
        : defaultCueMode;
    const selectedTags = Array.isArray(parsed.selectedTags)
      ? parsed.selectedTags.filter((t): t is string => typeof t === 'string')
      : [];
    return { cueMode, selectedTags };
  } catch {
    return { cueMode: defaultCueMode, selectedTags: [] };
  }
}

export function saveCratePrefs(crateId: string, prefs: CratePlayPrefs): void {
  safeSet(`${PREF_KEY_PREFIX}${crateId}`, JSON.stringify(prefs));
}

export function clearCrateLocalState(crateId: string): void {
  clearPersistedRound(crateId);
  safeRemove(`${PREF_KEY_PREFIX}${crateId}`);
  try {
    const prefix = `${BAG_KEY_PREFIX}${crateId}::`;
    const toRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(prefix)) toRemove.push(k);
    }
    for (const k of toRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // Ignore
  }
}
