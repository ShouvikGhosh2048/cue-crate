import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyDecodedCue,
  createRound,
  markStatsRecorded,
  submitSkip,
  submitTrackGuess,
} from '../reducer';
import {
  canonicalTagGroupsSignature,
  drawNextTrackId,
  filterTracksByTagGroups,
  tagGroupsEqual,
} from '../shuffleBag';
import { normalizeArtist, searchTracks } from '../../lib/search';
import { DEFAULT_STEP_DURATIONS, type RoundState, type TrackItem } from '../../types/crate';
import {
  clearPersistedRound,
  loadCratePrefs,
  loadCrateStats,
  loadPersistedRound,
  loadShuffleBag,
  migrateLegacyIndexedDbMetadata,
  recordRoundResultLocal,
  savePersistedRound,
  saveShuffleBag,
  syncCrateTrackMapHash,
} from '../../lib/persistence';
import { computeCrateId, computeTrackMapHash } from '../../lib/zipParserCore';
import { DEMO_CRATE_ID } from '../../lib/demoCrate';
import { computeEffectiveSteps } from '../../audio/analysis';

const TRACKS: TrackItem[] = [
  {
    id: 't1',
    file: 'a.mp3',
    title: 'Ode to Joy',
    artist: 'Ludwig van Beethoven',
    album: 'Symphony No. 9',
    tags: ['classical', 'german'],
    aliases: ['Beethoven 9th'],
  },
  {
    id: 't2',
    file: 'b.mp3',
    title: 'Für Elise',
    artist: 'Ludwig van Beethoven',
    album: 'Bagatelle',
    tags: ['classical', 'piano'],
    aliases: [],
  },
  {
    id: 't3',
    file: 'c.mp3',
    title: 'Ode to Joy',
    artist: 'Another Orchestra',
    album: 'Live Tribute',
    tags: ['orchestral'],
    aliases: [],
  },
];

const ANIME_TRACKS: TrackItem[] = [
  {
    id: 'a1',
    file: '1.mp3',
    title: 'Blue Bird',
    artist: 'Ikimonogakari',
    tags: ['anime opening', 'naruto'],
    aliases: [],
  },
  {
    id: 'a2',
    file: '2.mp3',
    title: 'Wind',
    artist: 'Akeboshi',
    tags: ['anime ending', 'naruto'],
    aliases: [],
  },
  {
    id: 'a3',
    file: '3.mp3',
    title: 'Cha-La Head-Cha-La',
    artist: 'Hironobu Kageyama',
    tags: ['anime opening', 'dbz'],
    aliases: [],
  },
  {
    id: 'a4',
    file: '4.mp3',
    title: 'Unravel',
    artist: 'TK',
    tags: ['anime opening', 'tokyo ghoul'],
    aliases: [],
  },
];

describe('gameplay reducer, search, AND/OR tag filters, shuffle bag, and localStorage persistence', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('scores exact, right-artist, miss, prevents duplicates, and ends on 6th attempt', () => {
    let round = createRound({
      crateId: 'c1',
      revisionId: 'r1',
      trackId: 't1',
      cueMode: 'intro',
      stepDurations: DEFAULT_STEP_DURATIONS,
      activeTagGroups: [],
    });

    round = submitTrackGuess(round, TRACKS[1]!, TRACKS[0]!);
    expect(round.guesses).toHaveLength(1);
    expect(round.guesses[0]).toMatchObject({ kind: 'guess', outcome: 'artist' });
    expect(round.status).toBe('playing');

    const afterDup = submitTrackGuess(round, TRACKS[1]!, TRACKS[0]!);
    expect(afterDup.guesses).toHaveLength(1);

    round = submitTrackGuess(round, TRACKS[2]!, TRACKS[0]!);
    expect(round.guesses[1]).toMatchObject({ kind: 'guess', outcome: 'miss' });

    round = submitSkip(round);
    round = submitSkip(round);
    round = submitSkip(round);
    expect(round.status).toBe('playing');
    round = submitSkip(round);
    expect(round.status).toBe('lost');
    expect(round.guesses).toHaveLength(6);

    expect(submitTrackGuess(round, TRACKS[0]!, TRACKS[0]!).status).toBe('lost');

    const marked = markStatsRecorded(round);
    expect(marked.statsRecorded).toBe(true);
    expect(markStatsRecorded(marked)).toBe(marked);
  });

  it('supports OR within a group and AND across groups like (anime opening) & (naruto || dbz)', () => {
    // Pure OR (single group)
    const orOnly = filterTracksByTagGroups(TRACKS, [['piano', 'orchestral']]);
    expect(orOnly.map((t) => t.id)).toEqual(['t2', 't3']);

    // Combined AND of OR-groups: (anime opening) & (naruto || dbz)
    const combined = filterTracksByTagGroups(ANIME_TRACKS, [
      ['anime opening'],
      ['naruto', 'dbz'],
    ]);
    expect(combined.map((t) => t.id)).toEqual(['a1', 'a3']);

    // Canonical equality ignores group order, tag order, and case
    expect(
      tagGroupsEqual(
        [['anime opening'], ['naruto', 'dbz']],
        [['DBZ', 'Naruto'], ['Anime Opening']],
      ),
    ).toBe(true);
    expect(canonicalTagGroupsSignature([])).toBe('[]');
    expect(canonicalTagGroupsSignature([[]])).toBe('[]');

    // Shuffle bag shares key across equivalent group orderings
    saveShuffleBag('anime-crate', [['anime opening'], ['naruto', 'dbz']], ['a3']);
    expect(
      loadShuffleBag('anime-crate', [['DBZ', 'Naruto'], ['Anime Opening']]),
    ).toEqual(['a3']);
  });

  it('avoids immediate repeats on shuffle refill', () => {
    const single = drawNextTrackId(['t1'], [], 't1');
    expect(single.nextTrackId).toBe('t1');

    for (let trial = 0; trial < 20; trial++) {
      const draw = drawNextTrackId(['t1', 't2'], [], 't1');
      expect(draw.nextTrackId).toBe('t2');
    }
  });

  it('searches aliases and flags duplicate titles for disambiguation', () => {
    const aliasMatches = searchTracks(TRACKS, 'Beethoven 9th', new Set());
    expect(aliasMatches[0]?.track.id).toBe('t1');
    expect(aliasMatches[0]?.needsDisambiguation).toBe(true);

    // Strong matches suppress unrelated subsequence-only noise (even when already guessed)
    const strongOnly = searchTracks(TRACKS, 'beeth', new Set(['t1', 't2']));
    expect(strongOnly.map((m) => m.track.id)).toEqual(['t1', 't2']);

    // Punctuation-only queries do not match arbitrary tracks
    expect(searchTracks(TRACKS, '???', new Set())).toHaveLength(0);
    const punctTracks: TrackItem[] = [
      ...TRACKS,
      {
        id: 't4',
        file: 'd.mp3',
        title: 'Who???',
        artist: 'Mystery',
        tags: [],
        aliases: [],
      },
    ];
    expect(searchTracks(punctTracks, '???', new Set()).map((m) => m.track.id)).toEqual(['t4']);
  });

  it('keeps distinct non-Latin artists and titles searchable', () => {
    const tracks = [
      { ...TRACKS[0]!, title: '夜空', artist: '月' },
      { ...TRACKS[1]!, title: '清晨', artist: '日' },
    ];
    expect(normalizeArtist('月')).not.toBe(normalizeArtist('日'));
    expect(searchTracks(tracks, '清晨', new Set()).map((m) => m.track.id)).toEqual(['t2']);
  });

  it('persists round state, records stats in localStorage, and migrates legacy activeTags/selectedTags', () => {
    const round = submitSkip(
      createRound({
        crateId: 'persist-test',
        revisionId: 'rev-1',
        trackId: 't1',
        cueMode: 'random',
        stepDurations: DEFAULT_STEP_DURATIONS,
        activeTagGroups: [['classical'], ['piano', 'german']],
      }),
    );
    const frozen = { ...round, cueOffset: 12.5 };
    savePersistedRound(frozen);
    expect(loadPersistedRound('persist-test')).toEqual(frozen);

    // Legacy prefs migration (selectedTags -> tagGroups)
    window.localStorage.setItem(
      'cuecrate:v1:pref:legacy-crate',
      JSON.stringify({ cueMode: 'custom', selectedTags: ['naruto', 'dbz'] }),
    );
    expect(loadCratePrefs('legacy-crate', 'intro')).toEqual({
      cueMode: 'custom',
      tagGroups: [['naruto', 'dbz']],
    });

    // Legacy round migration (activeTags -> activeTagGroups)
    window.localStorage.setItem(
      'cuecrate:v1:round:legacy-crate',
      JSON.stringify({
        crateId: 'legacy-crate',
        revisionId: 'r1',
        trackId: 't1',
        cueMode: 'intro',
        cueOffset: 0,
        cueWarning: null,
        effectiveSteps: DEFAULT_STEP_DURATIONS,
        stageIndex: 1,
        guesses: [{ kind: 'skip', stageIndex: 0 }],
        status: 'playing',
        statsRecorded: false,
        activeTags: ['classical'],
      }),
    );
    expect(loadPersistedRound('legacy-crate')?.activeTagGroups).toEqual([['classical']]);

    // Local stats persistence
    const s1 = recordRoundResultLocal('persist-test', { won: true, winningStageIndex: 1 });
    expect(s1.played).toBe(1);
    expect(s1.won).toBe(1);
    expect(s1.currentStreak).toBe(1);
    expect(s1.bestStreak).toBe(1);
    expect(s1.distribution[1]).toBe(1);

    const s2 = recordRoundResultLocal('persist-test', { won: false });
    expect(s2.played).toBe(2);
    expect(s2.currentStreak).toBe(0);
    expect(s2.bestStreak).toBe(1);
    expect(loadCrateStats('persist-test')).toEqual(s2);
  });

  it('rejects corrupted persisted rounds instead of crashing', () => {
    const validBase: RoundState = {
      crateId: 'corrupt-crate',
      revisionId: 'r1',
      trackId: 't1',
      cueMode: 'intro',
      cueOffset: 0,
      cueWarning: null,
      effectiveSteps: DEFAULT_STEP_DURATIONS,
      stageIndex: 1,
      guesses: [{ kind: 'skip', stageIndex: 0 }],
      status: 'playing',
      statsRecorded: false,
      activeTagGroups: [],
    };

    // Null guess entry
    window.localStorage.setItem(
      'cuecrate:v1:round:corrupt-crate',
      JSON.stringify({ ...validBase, guesses: [null] }),
    );
    expect(loadPersistedRound('corrupt-crate')).toBeNull();

    // More than 6 guesses
    window.localStorage.setItem(
      'cuecrate:v1:round:corrupt-crate',
      JSON.stringify({
        ...validBase,
        guesses: Array.from({ length: 7 }, (_, i) => ({ kind: 'skip', stageIndex: i % 6 })),
      }),
    );
    expect(loadPersistedRound('corrupt-crate')).toBeNull();

    // Invalid stageIndex
    window.localStorage.setItem(
      'cuecrate:v1:round:corrupt-crate',
      JSON.stringify({ ...validBase, stageIndex: 9 }),
    );
    expect(loadPersistedRound('corrupt-crate')).toBeNull();

    // Decreasing effectiveSteps rejected
    window.localStorage.setItem(
      'cuecrate:v1:round:corrupt-crate',
      JSON.stringify({ ...validBase, effectiveSteps: [1, 5, 4, 7, 11, 16] }),
    );
    expect(loadPersistedRound('corrupt-crate')).toBeNull();

    // Valid rounded non-decreasing steps for a 120ms recording are accepted
    const shortSteps = computeEffectiveSteps(DEFAULT_STEP_DURATIONS, 0.12);
    window.localStorage.setItem(
      'cuecrate:v1:round:corrupt-crate',
      JSON.stringify({ ...validBase, effectiveSteps: shortSteps }),
    );
    expect(loadPersistedRound('corrupt-crate')?.effectiveSteps).toEqual(shortSteps);

    // Impossible guess identity: different track marked exact
    window.localStorage.setItem(
      'cuecrate:v1:round:corrupt-crate',
      JSON.stringify({
        ...validBase,
        status: 'won',
        stageIndex: 0,
        guesses: [
          {
            kind: 'guess',
            stageIndex: 0,
            trackId: 'other-track',
            title: 'Other',
            artist: 'Other',
            outcome: 'exact',
          },
        ],
      }),
    );
    expect(loadPersistedRound('corrupt-crate')).toBeNull();

    // Impossible guess identity: actual target marked miss
    window.localStorage.setItem(
      'cuecrate:v1:round:corrupt-crate',
      JSON.stringify({
        ...validBase,
        status: 'playing',
        stageIndex: 1,
        guesses: [
          {
            kind: 'guess',
            stageIndex: 0,
            trackId: 't1',
            title: 'Ode to Joy',
            artist: 'Ludwig van Beethoven',
            outcome: 'miss',
          },
        ],
      }),
    );
    expect(loadPersistedRound('corrupt-crate')).toBeNull();

    // Impossible won round with zero guesses
    window.localStorage.setItem(
      'cuecrate:v1:round:corrupt-crate',
      JSON.stringify({ ...validBase, status: 'won', guesses: [], stageIndex: 0 }),
    );
    expect(loadPersistedRound('corrupt-crate')).toBeNull();

    // Impossible playing round with statsRecorded=true
    window.localStorage.setItem(
      'cuecrate:v1:round:corrupt-crate',
      JSON.stringify({ ...validBase, status: 'playing', statsRecorded: true }),
    );
    expect(loadPersistedRound('corrupt-crate')).toBeNull();

    // Impossible lost round with fewer than 6 guesses
    window.localStorage.setItem(
      'cuecrate:v1:round:corrupt-crate',
      JSON.stringify({ ...validBase, status: 'lost', stageIndex: 5 }),
    );
    expect(loadPersistedRound('corrupt-crate')).toBeNull();

    // Validated cueOffset from resolveCueForTrack replaces a stale saved offset on shorter recordings
    const staleOffsetRound = { ...validBase, cueOffset: 12 };
    const updated = applyDecodedCue(staleOffsetRound, {
      cueOffset: 0,
      cueWarning: 'Short track',
      effectiveSteps: [0.5, 1, 2, 3, 4, 6],
    });
    expect(updated.cueOffset).toBe(0);

    // clearPersistedRound removes saved round cleanly
    savePersistedRound(validBase as ReturnType<typeof createRound>);
    expect(loadPersistedRound('corrupt-crate')).not.toBeNull();
    clearPersistedRound('corrupt-crate');
    expect(loadPersistedRound('corrupt-crate')).toBeNull();
  });

  it('prevents corrupted bag-order metadata from deleting unrelated keys', () => {
    const round = createRound({
      crateId: 'lru-safe',
      revisionId: 'r1',
      trackId: 't1',
      cueMode: 'intro',
      stepDurations: DEFAULT_STEP_DURATIONS,
      activeTagGroups: [],
    });
    savePersistedRound(round);

    // Poison bag-order with the round key and fill past MAX_BAGS_PER_CRATE
    window.localStorage.setItem(
      'cuecrate:v1:bag-order:lru-safe',
      JSON.stringify(['cuecrate:v1:round:lru-safe', 'cuecrate:v1:stats:lru-safe']),
    );
    for (let i = 0; i < 10; i++) {
      saveShuffleBag('lru-safe', [[`t${i}`]], [`id-${i}`]);
    }

    expect(loadPersistedRound('lru-safe')).toEqual(round);
  });

  it('migrates legacy IndexedDB crate stats, prefs, and rounds before deleting cue-crate-db', async () => {
    const legacyManifest = {
      version: 1,
      name: 'My Old Pack',
      defaultCueMode: 'intro' as const,
      stepDurations: DEFAULT_STEP_DURATIONS,
      tracks: TRACKS,
    };
    const oldId = 'crate-legacy-random-uuid';
    const newId = computeCrateId(legacyManifest);

    // Legacy prefs and round stored under old random ID with legacy selectedTags/activeTags
    window.localStorage.setItem(
      `cuecrate:v1:pref:${oldId}`,
      JSON.stringify({ cueMode: 'random', selectedTags: ['classical'] }),
    );
    window.localStorage.setItem(
      `cuecrate:v1:round:${oldId}`,
      JSON.stringify({
        crateId: oldId,
        revisionId: 'old-rev',
        trackId: 't1',
        cueMode: 'random',
        cueOffset: 4,
        cueWarning: null,
        effectiveSteps: DEFAULT_STEP_DURATIONS,
        stageIndex: 1,
        guesses: [{ kind: 'skip', stageIndex: 0 }],
        status: 'playing',
        statsRecorded: false,
        activeTags: ['classical'],
      }),
    );

    const legacyRecords = [
      {
        id: oldId,
        isBuiltIn: false,
        manifest: legacyManifest,
        stats: {
          played: 7,
          won: 5,
          currentStreak: 2,
          bestStreak: 4,
          distribution: [1, 2, 1, 1, 0, 0],
        },
      },
      {
        id: DEMO_CRATE_ID,
        isBuiltIn: true,
        manifest: legacyManifest,
        stats: {
          played: 2,
          won: 1,
          currentStreak: 1,
          bestStreak: 1,
          distribution: [1, 0, 0, 0, 0, 0],
        },
      },
    ];

    let deletedDbName: string | null = null;
    let deletedBeforeRead = false;
    let readDone = false;

    const fakeIndexedDb = {
      databases: vi.fn(async () => [{ name: 'cue-crate-db', version: 2 }]),
      open: vi.fn(() => {
        const req: Record<string, unknown> = {};
        queueMicrotask(() => {
          const fakeDb = {
            objectStoreNames: { contains: (name: string) => name === 'crates' },
            close: vi.fn(),
            transaction: () => ({
              objectStore: () => ({
                getAll: () => {
                  const getReq: Record<string, unknown> = {};
                  queueMicrotask(() => {
                    readDone = true;
                    getReq.result = legacyRecords;
                    (getReq.onsuccess as (() => void) | undefined)?.();
                  });
                  return getReq;
                },
              }),
            }),
          };
          req.result = fakeDb;
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req;
      }),
      deleteDatabase: vi.fn((name: string) => {
        deletedDbName = name;
        if (!readDone) deletedBeforeRead = true;
        const delReq: Record<string, unknown> = {};
        queueMicrotask(() => {
          (delReq.onsuccess as (() => void) | undefined)?.();
        });
        return delReq;
      }),
    };

    const originalIdb = globalThis.indexedDB;
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      writable: true,
      value: fakeIndexedDb,
    });
    try {
      // Simulate quota failure on first migration: legacy DB must NOT be deleted!
      const setItemSpy = vi
        .spyOn(Storage.prototype, 'setItem')
        .mockImplementation(() => {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        });
      try {
        await migrateLegacyIndexedDbMetadata();
      } finally {
        setItemSpy.mockRestore();
      }
      expect(deletedDbName).toBeNull();
      expect(window.localStorage.getItem('cuecrate:v1:idb-migrated')).toBeNull();

      // Legacy filtered shuffle bags (both remapped local crate AND unchanged demo ID)
      window.localStorage.setItem(
        `cuecrate:v1:bag:${oldId}::["classical"]`,
        JSON.stringify(['t2']),
      );
      window.localStorage.setItem(
        `cuecrate:v1:bag:${DEMO_CRATE_ID}::["german"]`,
        JSON.stringify(['d2']),
      );

      // Now retry migration with storage writable -> succeeds and deletes DB
      await migrateLegacyIndexedDbMetadata();

      expect(deletedBeforeRead).toBe(false);
      expect(deletedDbName).toBe('cue-crate-db');
      expect(loadCrateStats(newId)).toEqual(legacyRecords[0]!.stats);
      expect(loadCratePrefs(newId, 'intro')).toEqual({
        cueMode: 'random',
        tagGroups: [['classical']],
      });
      expect(
        window.localStorage.getItem(`cuecrate:v1:bag:${newId}::[["classical"]]`),
      ).toBe(JSON.stringify(['t2']));
      expect(
        window.localStorage.getItem(`cuecrate:v1:bag:${DEMO_CRATE_ID}::[["german"]]`),
      ).toBe(JSON.stringify(['d2']));
      expect(loadShuffleBag(newId, [['classical']])).toEqual(['t2']);
      expect(loadShuffleBag(DEMO_CRATE_ID, [['german']])).toEqual(['d2']);
      const migratedRound = loadPersistedRound(newId);
      expect(migratedRound?.crateId).toBe(newId);
      expect(migratedRound?.trackId).toBe('t1');
      expect(migratedRound?.activeTagGroups).toEqual([['classical']]);
    } finally {
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        writable: true,
        value: originalIdb,
      });
    }
  });

  it('does not reject when indexedDB getter throws SecurityError and clears stale bags when track IDs are reassigned', async () => {
    const originalDesc = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      get() {
        throw new DOMException('Blocked', 'SecurityError');
      },
    });
    try {
      await expect(migrateLegacyIndexedDbMetadata()).resolves.toBeUndefined();
    } finally {
      if (originalDesc) {
        Object.defineProperty(globalThis, 'indexedDB', originalDesc);
      }
    }

    // Track ID reassignment clears stale shuffle bags while keeping stats intact
    const hashA = computeTrackMapHash(TRACKS);
    const swappedTracks = [
      { ...TRACKS[0]!, id: 't2' },
      { ...TRACKS[1]!, id: 't1' },
      TRACKS[2]!,
    ];
    const hashB = computeTrackMapHash(swappedTracks);
    expect(hashA).not.toBe(hashB);

    recordRoundResultLocal('swap-crate', { won: true, winningStageIndex: 0 });
    saveShuffleBag('swap-crate', [], ['t1', 't2']);
    expect(syncCrateTrackMapHash('swap-crate', hashA)).toBe(false);
    expect(loadShuffleBag('swap-crate', [])).toEqual(['t1', 't2']);

    expect(syncCrateTrackMapHash('swap-crate', hashB)).toBe(true);
    expect(loadShuffleBag('swap-crate', [])).toEqual([]);
    expect(loadCrateStats('swap-crate').won).toBe(1);
  });

  it('caps shuffle bags per crate and keeps stats advancing under storage quota failures', () => {
    for (let i = 0; i < 12; i++) {
      saveShuffleBag('bag-cap-crate', [[`tag-${i}`]], [`t-${i}`]);
    }
    const remainingBagKeys = Object.keys(window.localStorage).filter((k) =>
      k.startsWith('cuecrate:v1:bag:bag-cap-crate::'),
    );
    expect(remainingBagKeys.length).toBeLessThanOrEqual(8);

    // First round writes normally
    const s1 = recordRoundResultLocal('quota-crate', { won: true, winningStageIndex: 0 });
    expect(s1.played).toBe(1);
    expect(s1.currentStreak).toBe(1);

    // Block all setItem writes; fallbackStats still advances session stats cleanly
    const setItemSpy = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      });
    try {
      const s2 = recordRoundResultLocal(
        'quota-crate',
        { won: true, winningStageIndex: 1 },
        s1,
      );
      const s3 = recordRoundResultLocal(
        'quota-crate',
        { won: true, winningStageIndex: 2 },
        s2,
      );
      expect(s2.played).toBe(2);
      expect(s2.currentStreak).toBe(2);
      expect(s3.played).toBe(3);
      expect(s3.won).toBe(3);
      expect(s3.currentStreak).toBe(3);
      expect(s3.bestStreak).toBe(3);
    } finally {
      setItemSpy.mockRestore();
    }
  });
});
