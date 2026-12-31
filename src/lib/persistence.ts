import {
  createEmptyStats,
  MAX_GUESSES,
  type CrateManifest,
  type CrateStats,
  type CueMode,
  type GuessEntry,
  type RoundState,
  type RoundStatus,
  type StepDurations,
  type TagFilterGroups,
} from '../types/crate';
import {
  canonicalTagGroupsSignature,
  normalizeTagGroups,
} from '../game/shuffleBag';
import { DEMO_CRATE_ID } from './demoCrate';
import { computeCrateId } from './zipParserCore';

const ROUND_KEY_PREFIX = 'cuecrate:v1:round:';
const BAG_KEY_PREFIX = 'cuecrate:v1:bag:';
const BAG_ORDER_KEY_PREFIX = 'cuecrate:v1:bag-order:';
const TRACK_MAP_KEY_PREFIX = 'cuecrate:v1:trackmap:';
const PREF_KEY_PREFIX = 'cuecrate:v1:pref:';
const STATS_KEY_PREFIX = 'cuecrate:v1:stats:';
const LEGACY_IDB_MIGRATED_KEY = 'cuecrate:v1:idb-migrated';
const LEGACY_IDB_NAME = 'cue-crate-db';

const MAX_BAGS_PER_CRATE = 8;

let legacyMigrationPromise: Promise<void> | null = null;

export interface CratePlayPrefs {
  cueMode: CueMode;
  tagGroups: TagFilterGroups;
}

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeRemove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore
  }
}

function listAllShuffleBagKeys(): string[] {
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(BAG_KEY_PREFIX)) {
        keys.push(k);
      }
    }
    return keys;
  } catch {
    return [];
  }
}

function loadBagOrder(crateId: string): string[] {
  const raw = safeGet(`${BAG_ORDER_KEY_PREFIX}${crateId}`);
  if (!raw) return [];
  const crateBagPrefix = `${BAG_KEY_PREFIX}${crateId}::`;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter(
          (v): v is string =>
            typeof v === 'string' && v.startsWith(crateBagPrefix),
        )
      : [];
  } catch {
    return [];
  }
}

function saveBagOrder(crateId: string, order: string[]): void {
  const key = `${BAG_ORDER_KEY_PREFIX}${crateId}`;
  if (order.length === 0) {
    safeRemove(key);
    return;
  }
  try {
    window.localStorage.setItem(key, JSON.stringify(order));
  } catch {
    // Non-critical metadata
  }
}

function evictOneShuffleBag(excludeKey?: string): boolean {
  const bagKeys = listAllShuffleBagKeys().filter((k) => k !== excludeKey);
  if (bagKeys.length === 0) return false;

  // Prefer evicting the oldest tracked bag if possible; otherwise evict the first found
  const bagSet = new Set(bagKeys);
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(BAG_ORDER_KEY_PREFIX)) {
        const crateId = k.slice(BAG_ORDER_KEY_PREFIX.length);
        const order = loadBagOrder(crateId);
        const victimIdx = order.findIndex((entry) => bagSet.has(entry));
        if (victimIdx >= 0) {
          const victim = order[victimIdx]!;
          if (victim.startsWith(BAG_KEY_PREFIX)) {
            safeRemove(victim);
          }
          order.splice(victimIdx, 1);
          saveBagOrder(crateId, order);
          return true;
        }
      }
    }
  } catch {
    // Fall back to direct removal below
  }

  safeRemove(bagKeys[0]!);
  return true;
}

function safeSet(
  key: string,
  value: string,
  options: { evictBagsOnQuota?: boolean } = { evictBagsOnQuota: true },
): boolean {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    if (!options.evictBagsOnQuota) return false;
  }

  // Quota error: evict shuffle bags (oldest first) and retry until write succeeds or none remain
  let attempts = 0;
  while (attempts < 64 && evictOneShuffleBag(key)) {
    attempts += 1;
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch {
      // Continue evicting
    }
  }
  return false;
}

function parseTagGroupsValue(rawGroups: unknown, legacyTags: unknown): TagFilterGroups {
  if (Array.isArray(rawGroups)) {
    const valid = rawGroups
      .filter((g): g is unknown[] => Array.isArray(g))
      .map((g) => g.filter((t): t is string => typeof t === 'string'));
    return normalizeTagGroups(valid);
  }
  if (Array.isArray(legacyTags)) {
    const flat = legacyTags.filter((t): t is string => typeof t === 'string');
    return flat.length > 0 ? normalizeTagGroups([flat]) : [];
  }
  return [];
}

function isValidGuessEntry(raw: unknown): raw is GuessEntry {
  if (typeof raw !== 'object' || raw === null) return false;
  const g = raw as Record<string, unknown>;
  if (
    typeof g.stageIndex !== 'number' ||
    !Number.isInteger(g.stageIndex) ||
    g.stageIndex < 0 ||
    g.stageIndex >= MAX_GUESSES
  ) {
    return false;
  }
  if (g.kind === 'skip') {
    return true;
  }
  if (g.kind === 'guess') {
    return (
      typeof g.trackId === 'string' &&
      typeof g.title === 'string' &&
      typeof g.artist === 'string' &&
      (g.album === undefined || typeof g.album === 'string') &&
      (g.outcome === 'exact' || g.outcome === 'artist' || g.outcome === 'miss')
    );
  }
  return false;
}

function isValidStepDurations(raw: unknown): raw is StepDurations {
  if (!Array.isArray(raw) || raw.length !== MAX_GUESSES) return false;
  let prev = 0;
  for (const step of raw) {
    // computeEffectiveSteps can clamp very short recordings to equal trailing steps (non-decreasing > 0)
    if (typeof step !== 'number' || !Number.isFinite(step) || step <= 0 || step < prev) {
      return false;
    }
    prev = step;
  }
  return true;
}

function normalizeStatsObject(raw: unknown): CrateStats | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = raw as Partial<CrateStats>;
  const nonNegInt = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
  const rawDist = Array.isArray(parsed.distribution) ? parsed.distribution : [];
  const dist: [number, number, number, number, number, number] = [
    nonNegInt(rawDist[0]),
    nonNegInt(rawDist[1]),
    nonNegInt(rawDist[2]),
    nonNegInt(rawDist[3]),
    nonNegInt(rawDist[4]),
    nonNegInt(rawDist[5]),
  ];
  return {
    played: nonNegInt(parsed.played),
    won: nonNegInt(parsed.won),
    currentStreak: nonNegInt(parsed.currentStreak),
    bestStreak: nonNegInt(parsed.bestStreak),
    distribution: dist,
  };
}

export function loadCrateStats(crateId: string): CrateStats {
  const raw = safeGet(`${STATS_KEY_PREFIX}${crateId}`);
  if (!raw) return createEmptyStats();
  try {
    return normalizeStatsObject(JSON.parse(raw)) ?? createEmptyStats();
  } catch {
    return createEmptyStats();
  }
}

export function recordRoundResultLocal(
  crateId: string,
  result: { won: boolean; winningStageIndex?: number },
  fallbackStats?: CrateStats,
): CrateStats {
  const stored = loadCrateStats(crateId);
  const prev =
    fallbackStats && fallbackStats.played >= stored.played
      ? fallbackStats
      : stored;
  const dist: [number, number, number, number, number, number] = [
    prev.distribution[0],
    prev.distribution[1],
    prev.distribution[2],
    prev.distribution[3],
    prev.distribution[4],
    prev.distribution[5],
  ];

  let nextStreak = 0;
  if (result.won) {
    nextStreak = prev.currentStreak + 1;
    const idx = result.winningStageIndex ?? 0;
    if (idx >= 0 && idx < 6) {
      dist[idx] = (dist[idx] ?? 0) + 1;
    }
  }

  const nextStats: CrateStats = {
    played: prev.played + 1,
    won: prev.won + (result.won ? 1 : 0),
    currentStreak: nextStreak,
    bestStreak: Math.max(prev.bestStreak, nextStreak),
    distribution: dist,
  };

  safeSet(`${STATS_KEY_PREFIX}${crateId}`, JSON.stringify(nextStats));
  return nextStats;
}

export function loadPersistedRound(crateId: string): RoundState | null {
  const raw = safeGet(`${ROUND_KEY_PREFIX}${crateId}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<RoundState> & { activeTags?: unknown };
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.crateId !== crateId ||
      typeof parsed.trackId !== 'string' ||
      parsed.trackId.length === 0 ||
      !Array.isArray(parsed.guesses) ||
      parsed.guesses.length > MAX_GUESSES ||
      !parsed.guesses.every(isValidGuessEntry) ||
      !isValidStepDurations(parsed.effectiveSteps) ||
      typeof parsed.stageIndex !== 'number' ||
      !Number.isInteger(parsed.stageIndex) ||
      parsed.stageIndex < 0 ||
      parsed.stageIndex >= MAX_GUESSES ||
      (parsed.status !== 'playing' &&
        parsed.status !== 'won' &&
        parsed.status !== 'lost')
    ) {
      return null;
    }

    const guesses = parsed.guesses;
    const status: RoundStatus = parsed.status;
    const statsRecorded = Boolean(parsed.statsRecorded);

    // Every guess must align sequentially with stage 0..n-1, have no duplicate track guesses,
    // match target trackId iff outcome === 'exact', and have no exact match before the last entry
    const seenGuessedIds = new Set<string>();
    for (let i = 0; i < guesses.length; i++) {
      const entry = guesses[i]!;
      if (entry.stageIndex !== i) return null;
      if (entry.kind === 'guess') {
        if (seenGuessedIds.has(entry.trackId)) return null;
        seenGuessedIds.add(entry.trackId);
        if (entry.outcome === 'exact') {
          if (entry.trackId !== parsed.trackId) return null;
          if (i < guesses.length - 1) return null;
        } else if (entry.trackId === parsed.trackId) {
          return null;
        }
      }
    }

    const lastGuess = guesses[guesses.length - 1];
    const endedWithExact =
      lastGuess !== undefined &&
      lastGuess.kind === 'guess' &&
      lastGuess.outcome === 'exact';

    if (status === 'playing') {
      if (
        guesses.length >= MAX_GUESSES ||
        parsed.stageIndex !== guesses.length ||
        endedWithExact ||
        statsRecorded
      ) {
        return null;
      }
    } else if (status === 'won') {
      if (
        guesses.length === 0 ||
        !endedWithExact ||
        parsed.stageIndex !== guesses.length - 1
      ) {
        return null;
      }
    } else {
      // status === 'lost'
      if (
        guesses.length !== MAX_GUESSES ||
        endedWithExact ||
        parsed.stageIndex !== MAX_GUESSES - 1
      ) {
        return null;
      }
    }

    const cueOffset =
      parsed.cueOffset === null || parsed.cueOffset === undefined
        ? null
        : typeof parsed.cueOffset === 'number' &&
            Number.isFinite(parsed.cueOffset) &&
            parsed.cueOffset >= 0
          ? parsed.cueOffset
          : null;

    const activeTagGroups = parseTagGroupsValue(
      parsed.activeTagGroups,
      parsed.activeTags,
    );

    return {
      crateId: parsed.crateId,
      revisionId: typeof parsed.revisionId === 'string' ? parsed.revisionId : '',
      ...(typeof parsed.trackMapHash === 'string' && parsed.trackMapHash.length > 0
        ? { trackMapHash: parsed.trackMapHash }
        : {}),
      trackId: parsed.trackId,
      cueMode:
        parsed.cueMode === 'custom' || parsed.cueMode === 'random'
          ? parsed.cueMode
          : 'intro',
      cueOffset,
      cueWarning: typeof parsed.cueWarning === 'string' ? parsed.cueWarning : null,
      effectiveSteps: parsed.effectiveSteps,
      stageIndex: parsed.stageIndex,
      guesses,
      status,
      statsRecorded,
      activeTagGroups,
    };
  } catch {
    return null;
  }
}

export function savePersistedRound(round: RoundState): boolean {
  return safeSet(`${ROUND_KEY_PREFIX}${round.crateId}`, JSON.stringify(round));
}

export function clearPersistedRound(crateId: string): void {
  safeRemove(`${ROUND_KEY_PREFIX}${crateId}`);
}

export function syncCrateTrackMapHash(
  crateId: string,
  currentTrackMapHash: string,
): boolean {
  const key = `${TRACK_MAP_KEY_PREFIX}${crateId}`;
  const stored = safeGet(key);
  const changed = stored !== null && stored !== currentTrackMapHash;
  if (changed) {
    // Track IDs were reassigned: clear stale shuffle bags while preserving crate-level stats
    const crateBagPrefix = `${BAG_KEY_PREFIX}${crateId}::`;
    for (const bagKey of listAllShuffleBagKeys()) {
      if (bagKey.startsWith(crateBagPrefix)) {
        safeRemove(bagKey);
      }
    }
    safeRemove(`${BAG_ORDER_KEY_PREFIX}${crateId}`);
  }
  safeSet(key, currentTrackMapHash);
  return changed;
}

function makeBagKey(
  crateId: string,
  tagGroups: readonly (readonly string[])[],
): string {
  return `${BAG_KEY_PREFIX}${crateId}::${canonicalTagGroupsSignature(tagGroups)}`;
}

function makeLegacyFlatBagKey(
  crateId: string,
  tagGroups: readonly (readonly string[])[],
): string | null {
  const normalized = normalizeTagGroups(tagGroups);
  if (normalized.length !== 1) return null;
  const flatSig = normalized[0]!.map((t) => t.trim().toLowerCase()).sort();
  return `${BAG_KEY_PREFIX}${crateId}::${JSON.stringify(flatSig)}`;
}

export function loadShuffleBag(
  crateId: string,
  tagGroups: readonly (readonly string[])[],
): string[] {
  let raw = safeGet(makeBagKey(crateId, tagGroups));
  if (!raw) {
    const legacyKey = makeLegacyFlatBagKey(crateId, tagGroups);
    if (legacyKey) {
      raw = safeGet(legacyKey);
    }
  }
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string')
      : [];
  } catch {
    return [];
  }
}

export function saveShuffleBag(
  crateId: string,
  tagGroups: readonly (readonly string[])[],
  bag: readonly string[],
): void {
  const key = makeBagKey(crateId, tagGroups);
  const crateBagPrefix = `${BAG_KEY_PREFIX}${crateId}::`;
  const existingCrateBags = new Set(
    listAllShuffleBagKeys().filter((k) => k.startsWith(crateBagPrefix)),
  );

  // Reconcile tracked LRU order with existing bags strictly under this crate's prefix
  const order = loadBagOrder(crateId).filter(
    (k) => k !== key && existingCrateBags.has(k),
  );
  for (const existingKey of existingCrateBags) {
    if (existingKey !== key && !order.includes(existingKey)) {
      order.unshift(existingKey);
    }
  }

  while (order.length >= MAX_BAGS_PER_CRATE) {
    const oldest = order.shift();
    if (oldest && oldest.startsWith(crateBagPrefix)) {
      safeRemove(oldest);
    }
  }

  if (safeSet(key, JSON.stringify(bag), { evictBagsOnQuota: true })) {
    order.push(key);
    saveBagOrder(crateId, order);
  }
}

export function loadCratePrefs(
  crateId: string,
  defaultCueMode: CueMode,
): CratePlayPrefs {
  const raw = safeGet(`${PREF_KEY_PREFIX}${crateId}`);
  if (!raw) {
    return { cueMode: defaultCueMode, tagGroups: [] };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<CratePlayPrefs> & {
      selectedTags?: unknown;
    };
    const cueMode: CueMode =
      parsed.cueMode === 'intro' ||
      parsed.cueMode === 'custom' ||
      parsed.cueMode === 'random'
        ? parsed.cueMode
        : defaultCueMode;
    const tagGroups = parseTagGroupsValue(parsed.tagGroups, parsed.selectedTags);
    return { cueMode, tagGroups };
  } catch {
    return { cueMode: defaultCueMode, tagGroups: [] };
  }
}

export function saveCratePrefs(crateId: string, prefs: CratePlayPrefs): boolean {
  return safeSet(
    `${PREF_KEY_PREFIX}${crateId}`,
    JSON.stringify({
      cueMode: prefs.cueMode,
      tagGroups: normalizeTagGroups(prefs.tagGroups),
    }),
  );
}

interface LegacyStoredCrateRecord {
  id?: unknown;
  isBuiltIn?: unknown;
  manifest?: unknown;
  stats?: unknown;
}

function isLegacyManifestShape(raw: unknown): raw is CrateManifest {
  if (!raw || typeof raw !== 'object') return false;
  const m = raw as Partial<CrateManifest>;
  return (
    typeof m.name === 'string' &&
    Array.isArray(m.tracks) &&
    m.tracks.every(
      (t) =>
        t &&
        typeof t === 'object' &&
        typeof t.file === 'string' &&
        typeof t.title === 'string' &&
        typeof t.artist === 'string',
    )
  );
}

function convertLegacyBagSuffix(suffix: string): string {
  try {
    const parsed: unknown = JSON.parse(suffix);
    if (!Array.isArray(parsed)) return suffix;
    if (parsed.length === 0) return '[]';
    if (parsed.every((v): v is string => typeof v === 'string')) {
      return canonicalTagGroupsSignature([parsed]);
    }
    if (parsed.every((v): v is string[] => Array.isArray(v) && v.every((t) => typeof t === 'string'))) {
      return canonicalTagGroupsSignature(parsed);
    }
  } catch {
    // Keep original suffix if unparseable
  }
  return suffix;
}

function migrateLegacyCrateRecord(record: LegacyStoredCrateRecord): boolean {
  if (typeof record.id !== 'string' || !record.id) return true;
  const oldId = record.id;
  const isDemo = Boolean(record.isBuiltIn) || oldId === DEMO_CRATE_ID;
  const manifest = isLegacyManifestShape(record.manifest) ? record.manifest : null;

  let newId: string;
  if (isDemo) {
    newId = DEMO_CRATE_ID;
  } else if (manifest) {
    newId = computeCrateId(manifest);
  } else {
    return true;
  }

  let allCriticalWritesOk = true;

  // 1. Preserve legacy stats in localStorage (must succeed before deleting IndexedDB)
  const legacyStats = normalizeStatsObject(record.stats);
  if (legacyStats && legacyStats.played > 0) {
    const existingStats = loadCrateStats(newId);
    if (legacyStats.played > existingStats.played) {
      if (!safeSet(`${STATS_KEY_PREFIX}${newId}`, JSON.stringify(legacyStats))) {
        allCriticalWritesOk = false;
      }
    }
  }

  if (oldId !== newId) {
    // 2. Remap preferences (including legacy selectedTags)
    const oldPrefKey = `${PREF_KEY_PREFIX}${oldId}`;
    const newPrefKey = `${PREF_KEY_PREFIX}${newId}`;
    if (safeGet(oldPrefKey) && !safeGet(newPrefKey)) {
      const defaultMode: CueMode =
        manifest?.defaultCueMode === 'custom' || manifest?.defaultCueMode === 'random'
          ? manifest.defaultCueMode
          : 'intro';
      const migratedPrefs = loadCratePrefs(oldId, defaultMode);
      if (!saveCratePrefs(newId, migratedPrefs)) {
        allCriticalWritesOk = false;
      }
    }

    // 3. Remap active persisted round (including legacy activeTags)
    const oldRoundKey = `${ROUND_KEY_PREFIX}${oldId}`;
    const newRoundKey = `${ROUND_KEY_PREFIX}${newId}`;
    if (safeGet(oldRoundKey) && !safeGet(newRoundKey)) {
      const legacyRound = loadPersistedRound(oldId);
      if (legacyRound) {
        if (!savePersistedRound({ ...legacyRound, crateId: newId })) {
          allCriticalWritesOk = false;
        }
      }
    }
  }

  // 4. Remap & upgrade legacy flat-tag shuffle bags (including for unchanged demo ID)
  const oldBagPrefix = `${BAG_KEY_PREFIX}${oldId}::`;
  for (const key of listAllShuffleBagKeys()) {
    if (!key.startsWith(oldBagPrefix)) continue;
    const oldSuffix = key.slice(oldBagPrefix.length);
    const nextSuffix = convertLegacyBagSuffix(oldSuffix);
    const newBagKey = `${BAG_KEY_PREFIX}${newId}::${nextSuffix}`;
    if (newBagKey === key) continue;
    const rawBag = safeGet(key);
    if (rawBag && !safeGet(newBagKey)) {
      safeSet(newBagKey, rawBag, { evictBagsOnQuota: true });
    }
  }

  return allCriticalWritesOk;
}

async function runLegacyIndexedDbMigration(): Promise<void> {
  if (safeGet(LEGACY_IDB_MIGRATED_KEY) === '1') return;

  try {
    // Feature-detect inside try so restricted IndexedDB getters (SecurityError) never block gameplay
    const idb = typeof globalThis !== 'undefined' ? globalThis.indexedDB : undefined;
    if (!idb || typeof idb.open !== 'function') {
      safeSet(LEGACY_IDB_MIGRATED_KEY, '1');
      return;
    }

    // Avoid creating an empty database when browsers support indexedDB.databases()
    if (typeof idb.databases === 'function') {
      const existingDbs = await idb.databases();
      if (!existingDbs.some((d) => d.name === LEGACY_IDB_NAME)) {
        safeSet(LEGACY_IDB_MIGRATED_KEY, '1');
        return;
      }
    }

    const openResult = await new Promise<
      { status: 'open'; db: IDBDatabase } | { status: 'missing' } | { status: 'blocked' }
    >((resolve, reject) => {
      const request = idb.open(LEGACY_IDB_NAME);
      let abortedBecauseNew = false;

      request.onupgradeneeded = (event) => {
        if (event.oldVersion === 0) {
          abortedBecauseNew = true;
          request.transaction?.abort();
        }
      };
      request.onsuccess = () => resolve({ status: 'open', db: request.result });
      request.onerror = () => {
        if (abortedBecauseNew) {
          resolve({ status: 'missing' });
        } else {
          reject(request.error ?? new Error('Could not open legacy IndexedDB.'));
        }
      };
      request.onblocked = () => resolve({ status: 'blocked' });
    });

    if (openResult.status === 'missing') {
      safeSet(LEGACY_IDB_MIGRATED_KEY, '1');
      return;
    }
    if (openResult.status === 'blocked') {
      return;
    }

    const db = openResult.db;
    let allCriticalWritesOk = true;

    try {
      if (db.objectStoreNames.contains('crates')) {
        const records = await new Promise<LegacyStoredCrateRecord[]>((resolve, reject) => {
          const tx = db.transaction('crates', 'readonly');
          const req = tx.objectStore('crates').getAll();
          req.onsuccess = () =>
            resolve(Array.isArray(req.result) ? (req.result as LegacyStoredCrateRecord[]) : []);
          req.onerror = () =>
            reject(req.error ?? new Error('Could not read legacy crate metadata.'));
        });

        for (const rec of records) {
          if (!migrateLegacyCrateRecord(rec)) {
            allCriticalWritesOk = false;
          }
        }
      }
    } finally {
      db.close();
    }

    // Preserve legacy IndexedDB for retry if any critical metadata write failed (e.g. quota)
    if (!allCriticalWritesOk) {
      return;
    }

    // Delete legacy IndexedDB only AFTER metadata migration succeeds
    if (typeof idb.deleteDatabase === 'function') {
      await new Promise<void>((resolve) => {
        const delReq = idb.deleteDatabase(LEGACY_IDB_NAME);
        delReq.onsuccess = () => resolve();
        delReq.onerror = () => resolve();
        delReq.onblocked = () => resolve();
      });
    }
    safeSet(LEGACY_IDB_MIGRATED_KEY, '1');
  } catch {
    // Keep legacy DB intact so a future startup can retry migration; never block gameplay
  }
}

/**
 * One-time metadata migration from legacy IndexedDB (`cue-crate-db`) to localStorage.
 * Preserves stats, preferences, active rounds, and shuffle bags under deterministic crate IDs,
 * and deletes the legacy database only after migration succeeds.
 */
export function migrateLegacyIndexedDbMetadata(): Promise<void> {
  if (safeGet(LEGACY_IDB_MIGRATED_KEY) === '1') {
    return Promise.resolve();
  }
  if (!legacyMigrationPromise) {
    legacyMigrationPromise = runLegacyIndexedDbMigration().finally(() => {
      legacyMigrationPromise = null;
    });
  }
  return legacyMigrationPromise;
}
