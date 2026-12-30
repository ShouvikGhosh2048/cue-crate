import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, SlidersHorizontal, Flame, RotateCcw } from 'lucide-react';
import type {
  CueMode,
  DecodedTrackMeta,
  ImportReport,
  RoundState,
  StoredCrate,
  TrackItem,
} from './types/crate';
import { CueAudioEngine, type PlaybackSnapshot } from './audio/engine';
import { extractWaveformPeaks, resolveCueForTrack } from './audio/analysis';
import {
  cleanupOrphanRevisions,
  deleteCrate,
  getCrateBlob,
  listCrates,
  recordRoundResultAtomic,
  saveCrateAtomic,
  subscribeCrateSync,
} from './lib/crateDb';
import { parseZipCrate } from './lib/zipLoader';
import {
  DEMO_CRATE_ID,
  fetchDemoCrateZipBytes,
  LEGACY_DEMO_CRATE_IDS,
} from './lib/demoCrate';
import {
  clearCrateLocalState,
  loadActiveCrateId,
  loadCratePrefs,
  loadPersistedRound,
  loadShuffleBag,
  saveActiveCrateId,
  saveCratePrefs,
  savePersistedRound,
  saveShuffleBag,
} from './lib/persistence';
import {
  applyDecodedCue,
  createRound,
  getNextSkipIncrement,
  getUnlockedDuration,
  markStatsRecorded,
  submitSkip,
  submitTrackGuess,
} from './game/reducer';
import {
  collectCrateTags,
  drawNextTrackId,
  filterTracksByTags,
} from './game/shuffleBag';
import { CrateTabs } from './components/CrateTabs';
import { CueStrip } from './components/CueStrip';
import { FilterDrawer } from './components/FilterDrawer';
import { GuessBoard } from './components/GuessBoard';
import { TrackCombobox } from './components/TrackCombobox';
import { RevealPanel } from './components/RevealPanel';
import { LoadCrateModal } from './components/LoadCrateModal';

const INITIAL_PLAYBACK: PlaybackSnapshot = {
  isPlaying: false,
  mode: 'idle',
  position: 0,
  duration: 0,
};

function tagsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].map((t) => t.toLowerCase()).sort();
  const sb = [...b].map((t) => t.toLowerCase()).sort();
  return sa.every((val, i) => val === sb[i]);
}

export function App() {
  const engineRef = useRef<CueAudioEngine | null>(null);
  const getEngine = useCallback((): CueAudioEngine => {
    if (!engineRef.current) {
      engineRef.current = new CueAudioEngine();
    }
    return engineRef.current;
  }, []);

  const [crates, setCrates] = useState<StoredCrate[]>([]);
  const [activeCrateId, setActiveCrateId] = useState<string | null>(null);
  const [isInitializing, setIsInitializing] = useState(true);
  const [initError, setInitError] = useState<string | null>(null);
  const [demoUnavailable, setDemoUnavailable] = useState(false);

  const [cueMode, setCueMode] = useState<CueMode>('intro');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [round, setRound] = useState<RoundState | null>(null);
  // A fresh draw can reuse the same track and mode in a one-track pool.
  const [roundNumber, setRoundNumber] = useState(0);
  const [decodedMeta, setDecodedMeta] = useState<DecodedTrackMeta | null>(null);
  const [isDecoding, setIsDecoding] = useState(false);
  const [roundNotice, setRoundNotice] = useState<string | null>(null);
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [crateCoverUrl, setCrateCoverUrl] = useState<string | null>(null);
  const [playback, setPlayback] = useState<PlaybackSnapshot>(INITIAL_PLAYBACK);

  const [loadModalOpen, setLoadModalOpen] = useState(false);
  const [pendingPackUrl, setPendingPackUrl] = useState<string | null>(null);

  // Track failed decode IDs within the current attempt sequence to prevent infinite skip loops
  const failedDecodeIdsRef = useRef<Set<string>>(new Set());

  const activeCrate = useMemo(
    () => crates.find((c) => c.id === activeCrateId) ?? null,
    [crates, activeCrateId],
  );

  const availableTags = useMemo(
    () => (activeCrate ? collectCrateTags(activeCrate.manifest.tracks) : []),
    [activeCrate],
  );

  const filteredTracks = useMemo(
    () =>
      activeCrate
        ? filterTracksByTags(activeCrate.manifest.tracks, selectedTags)
        : [],
    [activeCrate, selectedTags],
  );

  const activeTrack = useMemo<TrackItem | null>(() => {
    if (!activeCrate || !round) return null;
    return (
      activeCrate.manifest.tracks.find((t) => t.id === round.trackId) ?? null
    );
  }, [activeCrate, round]);

  const guessedTrackIds = useMemo(() => {
    const ids = new Set<string>();
    if (round) {
      for (const entry of round.guesses) {
        if (entry.kind === 'guess') ids.add(entry.trackId);
      }
    }
    return ids;
  }, [round]);

  // Subscribe to Web Audio engine playback snapshots (StrictMode-safe)
  useEffect(() => {
    const engine = getEngine();
    const unsubscribe = engine.subscribe(setPlayback);
    return () => {
      unsubscribe();
      engine.dispose();
      if (engineRef.current === engine) {
        engineRef.current = null;
      }
    };
  }, [getEngine]);

  // Draw a fresh round for a crate + filter + cue mode
  const startNewRound = useCallback(
    (
      crate: StoredCrate,
      nextCueMode: CueMode,
      nextTags: string[],
      lastTrackId: string | null,
      excludeIds?: ReadonlySet<string>,
    ) => {
      engineRef.current?.stop();
      setDecodedMeta(null);

      let pool = filterTracksByTags(crate.manifest.tracks, nextTags);
      if (excludeIds && excludeIds.size > 0) {
        pool = pool.filter((t) => !excludeIds.has(t.id));
      }

      if (pool.length === 0) {
        setRound(null);
        return;
      }

      const poolIds = pool.map((t) => t.id);
      const existingBag = loadShuffleBag(crate.id, nextTags);
      const { nextTrackId, nextBag } = drawNextTrackId(
        poolIds,
        existingBag,
        lastTrackId,
      );

      if (!nextTrackId) {
        setRound(null);
        return;
      }

      saveShuffleBag(crate.id, nextTags, nextBag);
      const fresh = createRound({
        crateId: crate.id,
        revisionId: crate.activeRevisionId,
        trackId: nextTrackId,
        cueMode: nextCueMode,
        stepDurations: crate.manifest.stepDurations,
        activeTags: nextTags,
      });
      savePersistedRound(fresh);
      setRoundNumber((n) => n + 1);
      setRound(fresh);
    },
    [],
  );

  // Activate a crate, restoring its saved preferences and in-progress round
  const activateCrate = useCallback(
    (crate: StoredCrate) => {
      engineRef.current?.stop();
      setDecodedMeta(null);
      setCoverUrl(null);
      failedDecodeIdsRef.current.clear();
      setRoundNotice(null);
      setActiveCrateId(crate.id);
      saveActiveCrateId(crate.id);

      const prefs = loadCratePrefs(crate.id, crate.manifest.defaultCueMode);
      // Prune tags that no longer exist in crate manifest
      const validTagSet = new Set(
        collectCrateTags(crate.manifest.tracks).map((t) => t.tag.toLowerCase()),
      );
      const cleanedTags = prefs.selectedTags.filter((t) =>
        validTagSet.has(t.toLowerCase()),
      );

      setCueMode(prefs.cueMode);
      setSelectedTags(cleanedTags);

      const persisted = loadPersistedRound(crate.id);
      const trackStillExists =
        persisted &&
        persisted.revisionId === crate.activeRevisionId &&
        crate.manifest.tracks.some((t) => t.id === persisted.trackId);

      if (persisted && trackStillExists) {
        setRoundNumber((n) => n + 1);
        setRound(persisted);
      } else {
        startNewRound(crate, prefs.cueMode, cleanedTags, null);
      }
    },
    [startNewRound],
  );

  // Bootstrap IndexedDB + round-tripped Demo Crate + ?pack= query param
  useEffect(() => {
    let cancelled = false;

    const bootstrap = async () => {
      try {
        await cleanupOrphanRevisions();
        if (cancelled) return;
        let existing = await listCrates();

        // Remove superseded versions of the built-in demo.
        for (const legacyId of LEGACY_DEMO_CRATE_IDS) {
          if (existing.some((c) => c.id === legacyId)) {
            await deleteCrate(legacyId);
            clearCrateLocalState(legacyId);
          }
        }
        existing = await listCrates();

        if (!existing.some((c) => c.id === DEMO_CRATE_ID)) {
          try {
            const demoZipBytes = await fetchDemoCrateZipBytes();
            const parsedDemo = await parseZipCrate(
              demoZipBytes,
              'Classical Masterworks (Demo).zip',
            );
            if (cancelled) return;
            await saveCrateAtomic(parsedDemo, {
              fixedId: DEMO_CRATE_ID,
              isBuiltIn: true,
            });
            existing = await listCrates();
          } catch {
            // A missing demo or full storage must not block access to local crates.
            if (!cancelled) setDemoUnavailable(true);
          }
        }

        if (cancelled) return;
        setCrates(existing);

        const savedId = loadActiveCrateId();
        const initialCrate =
          existing.find((c) => c.id === savedId) ?? existing[0] ?? null;

        if (initialCrate) {
          activateCrate(initialCrate);
        }

        // Check for ?pack=<url> query parameter
        const params = new URLSearchParams(window.location.search);
        const packParam = params.get('pack');
        if (packParam && packParam.trim()) {
          setPendingPackUrl(packParam.trim());
          setLoadModalOpen(true);
        }
      } catch (err) {
        if (!cancelled) {
          setInitError(
            err instanceof Error
              ? err.message
              : 'Could not initialize local crate storage.',
          );
        }
      } finally {
        if (!cancelled) setIsInitializing(false);
      }
    };

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [activateCrate]);

  // Multi-tab BroadcastChannel sync
  useEffect(() => {
    let cancelled = false;
    const unsubscribe = subscribeCrateSync(async (msg) => {
      const updated = await listCrates().catch(() => null);
      if (cancelled || !updated) return;
      setCrates(updated);

      if (msg.crateId === activeCrateId) {
        if (msg.action === 'deleted') {
          const fallback = updated[0] ?? null;
          if (fallback) {
            activateCrate(fallback);
            setRoundNotice(
              'The active crate was deleted in another tab. Switched to another saved crate.',
            );
          } else {
            setActiveCrateId(null);
            setRound(null);
          }
        } else if (msg.action === 'replaced') {
          const refreshed = updated.find((c) => c.id === msg.crateId);
          if (refreshed) {
            activateCrate(refreshed);
            setRoundNotice('This crate was updated in another tab.');
          }
        }
      }
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [activeCrateId, activateCrate]);

  // Load crate-level cover art (never spoils individual tracks)
  useEffect(() => {
    const coverPath = activeCrate?.manifest.cover;
    setCrateCoverUrl(null);
    if (!activeCrate || !coverPath) {
      return;
    }

    let cancelled = false;
    let objectUrl: string | null = null;

    void getCrateBlob(
      activeCrate.id,
      activeCrate.activeRevisionId,
      coverPath,
    ).then((blob) => {
      if (cancelled || !blob) return;
      objectUrl = URL.createObjectURL(blob);
      setCrateCoverUrl(objectUrl);
    }).catch(() => {}); // Artwork is optional.

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [activeCrate?.id, activeCrate?.activeRevisionId, activeCrate?.manifest.cover]);

  // Persist round state on every change
  useEffect(() => {
    if (round) {
      savePersistedRound(round);
    }
  }, [round]);

  // Record stats strictly once when a round finishes
  useEffect(() => {
    if (!round || !activeCrate) return;
    if (round.status === 'playing' || round.statsRecorded) return;

    const won = round.status === 'won';
    const winningStageIndex = won ? round.guesses.length - 1 : undefined;

    setRound((prev) => (prev ? markStatsRecorded(prev) : prev));

    void recordRoundResultAtomic(activeCrate.id, {
      won,
      winningStageIndex,
    }).then((nextStats) => {
      if (!nextStats) return;
      setCrates((prev) =>
        prev.map((c) =>
          c.id === activeCrate.id ? { ...c, stats: nextStats } : c,
        ),
      );
    }).catch(() => {
      setRoundNotice('Could not save the result to browser storage.');
    });
  }, [round, activeCrate]);

  // Decode ONLY the active track & manage cover Object URL lifecycle
  const roundTrackId = round?.trackId ?? null;
  const roundCueMode = round?.cueMode ?? 'intro';
  const roundFrozenOffset = round?.cueOffset ?? null;

  useEffect(() => {
    const engine = getEngine();
    if (!activeCrate || !activeTrack || !roundTrackId) {
      engine.releaseActiveTrack();
      setIsDecoding(false);
      setDecodedMeta(null);
      setCoverUrl(null);
      return;
    }

    let cancelled = false;
    let createdCoverUrl: string | null = null;

    const loadActiveTrackAudio = async () => {
      setIsDecoding(true);
      setDecodedMeta(null);
      setCoverUrl(null);

      try {
        const audioBlob = await getCrateBlob(
          activeCrate.id,
          activeCrate.activeRevisionId,
          activeTrack.file,
        );
        if (cancelled) return;
        if (!audioBlob) {
          throw new Error(`Audio file "${activeTrack.file}" is missing from storage.`);
        }

        const trackKey = `${activeCrate.id}::${activeCrate.activeRevisionId}::${activeTrack.id}`;
        const audioBuffer = await engine.decodeTrack(trackKey, audioBlob);

        if (cancelled || !audioBuffer) return;

        // Clear failure counter once a track decodes cleanly
        failedDecodeIdsRef.current.clear();

        const resolved = resolveCueForTrack({
          audio: audioBuffer,
          cueMode: roundCueMode,
          baseSteps: activeCrate.manifest.stepDurations,
          customCueStart: activeTrack.cueStart,
          frozenCueOffset: roundFrozenOffset,
        });

        const peaks = extractWaveformPeaks(
          audioBuffer,
          resolved.cueOffset,
          resolved.effectiveSteps[5],
          104,
        );

        // Load optional track/crate cover blob
        const coverPath = activeTrack.cover ?? activeCrate.manifest.cover;
        if (coverPath) {
          const coverBlob = await getCrateBlob(
            activeCrate.id,
            activeCrate.activeRevisionId,
            coverPath,
          ).catch(() => null);
          if (!cancelled && coverBlob) {
            createdCoverUrl = URL.createObjectURL(coverBlob);
            setCoverUrl(createdCoverUrl);
          }
        } else {
          setCoverUrl(null);
        }

        if (cancelled) return;

        setDecodedMeta({
          trackId: activeTrack.id,
          duration: audioBuffer.duration,
          cueOffset: resolved.cueOffset,
          cueWarning: resolved.cueWarning,
          effectiveSteps: resolved.effectiveSteps,
          waveformPeaks: peaks,
          clipRegion: resolved.clipRegion,
        });

        setRound((prev) => {
          if (!prev || prev.trackId !== activeTrack.id ||
            prev.revisionId !== activeCrate.activeRevisionId || prev.cueMode !== roundCueMode) return prev;
          return applyDecodedCue(prev, {
            cueOffset: resolved.cueOffset,
            cueWarning: resolved.cueWarning,
            effectiveSteps: resolved.effectiveSteps,
          });
        });
      } catch {
        if (cancelled) return;
        // Corrupted or unsupported audio: skip cleanly without consuming a guess or breaking streak
        failedDecodeIdsRef.current.add(activeTrack.id);
        const remainingPool = filterTracksByTags(
          activeCrate.manifest.tracks,
          selectedTags,
        ).filter((t) => !failedDecodeIdsRef.current.has(t.id));

        if (remainingPool.length > 0) {
          setRoundNotice(
            `Skipped "${activeTrack.title}" because this browser could not decode its audio. Your streak is intact.`,
          );
          startNewRound(
            activeCrate,
            cueMode,
            selectedTags,
            activeTrack.id,
            failedDecodeIdsRef.current,
          );
        } else {
          setRoundNotice(
            `Could not decode any audio files in this filter pool. Verify the files are valid MP3, WAV, OGG, or M4A audio.`,
          );
          setRound(null);
        }
      } finally {
        if (!cancelled) setIsDecoding(false);
      }
    };

    void loadActiveTrackAudio();

    return () => {
      cancelled = true;
      if (createdCoverUrl) {
        URL.revokeObjectURL(createdCoverUrl);
      }
    };
    // Intentionally scoped to track/revision/mode changes so guesses don't re-decode audio
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCrate?.id, activeCrate?.activeRevisionId, roundTrackId, roundCueMode, roundNumber]);

  const handleTogglePlay = useCallback(() => {
    const engine = engineRef.current;
    if (!engine || !round || !decodedMeta) return;

    if (playback.isPlaying && playback.mode === 'snippet') {
      engine.stop();
      return;
    }

    const allowedDuration = getUnlockedDuration(round);
    const offset = round.cueOffset ?? decodedMeta.cueOffset;
    void engine.playSnippet(offset, allowedDuration).catch(() => {
      setRoundNotice('Could not start playback. Check your browser audio settings and try again.');
    });
  }, [round, decodedMeta, playback.isPlaying, playback.mode]);

  // Global Spacebar shortcut to play/stop audio cue
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (loadModalOpen || !round || !decodedMeta || !filteredTracks.length) return;
      if (event.code !== 'Space' || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'BUTTON' ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      if (!event.repeat) handleTogglePlay();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [loadModalOpen, round, decodedMeta, filteredTracks.length, handleTogglePlay]);

  const handleSubmitGuess = (candidate: TrackItem) => {
    if (!round || !activeTrack) return;
    engineRef.current?.stop();
    setRound((prev) =>
      prev ? submitTrackGuess(prev, candidate, activeTrack) : prev,
    );
  };

  const handleSkip = () => {
    if (!round) return;
    engineRef.current?.stop();
    setRound((prev) => (prev ? submitSkip(prev) : prev));
  };

  const handleNextTrack = () => {
    if (!activeCrate) return;
    setRoundNotice(null);
    failedDecodeIdsRef.current.clear();
    startNewRound(
      activeCrate,
      cueMode,
      selectedTags,
      round?.trackId ?? null,
    );
  };

  const handleChangeCueMode = (nextMode: CueMode) => {
    if (!activeCrate || nextMode === cueMode) return;
    setCueMode(nextMode);
    saveCratePrefs(activeCrate.id, { cueMode: nextMode, selectedTags });

    // If round has no guesses yet and user hasn't started guessing, apply immediately;
    // mid-round changes queue cleanly for the next track.
    if (!round || (round.status === 'playing' && round.guesses.length === 0)) {
      startNewRound(activeCrate, nextMode, selectedTags, null);
    }
  };

  const handleToggleTag = (tag: string) => {
    if (!activeCrate) return;
    const lower = tag.toLowerCase();
    const exists = selectedTags.some((t) => t.toLowerCase() === lower);
    const nextTags = exists
      ? selectedTags.filter((t) => t.toLowerCase() !== lower)
      : [...selectedTags, tag];

    setSelectedTags(nextTags);
    saveCratePrefs(activeCrate.id, { cueMode, selectedTags: nextTags });

    const nextPool = filterTracksByTags(activeCrate.manifest.tracks, nextTags);
    if (
      !round ||
      nextPool.length === 0 ||
      (round.status === 'playing' && round.guesses.length === 0)
    ) {
      startNewRound(activeCrate, cueMode, nextTags, null);
    }
  };

  const handleClearTags = () => {
    if (!activeCrate) return;
    setSelectedTags([]);
    saveCratePrefs(activeCrate.id, { cueMode, selectedTags: [] });
    if (!round || (round.status === 'playing' && round.guesses.length === 0)) {
      startNewRound(activeCrate, cueMode, [], null);
    }
  };

  const handleImportedCrate = async (
    saved: StoredCrate,
    _report: ImportReport,
  ) => {
    const updated = await listCrates();
    setCrates(updated);
    const current = updated.find((c) => c.id === saved.id);
    if (!current) throw new Error('The imported crate was deleted in another tab.');
    activateCrate(current);
    if (pendingPackUrl) {
      setPendingPackUrl(null);
      const url = new URL(window.location.href);
      url.searchParams.delete('pack');
      window.history.replaceState({}, '', url.toString());
    }
  };

  const handleDeletedCrate = async (deletedId: string) => {
    clearCrateLocalState(deletedId);
    const updated = await listCrates();
    setCrates(updated);
    if (activeCrateId === deletedId) {
      const next = updated[0] ?? null;
      if (next) {
        activateCrate(next);
      } else {
        setActiveCrateId(null);
        setRound(null);
      }
    }
  };

  const hasPendingNextRoundChanges = Boolean(
    round &&
      round.status === 'playing' &&
      round.guesses.length > 0 &&
      (round.cueMode !== cueMode || !tagsEqual(round.activeTags, selectedTags)),
  );

  const activeFilterCount =
    selectedTags.length + (cueMode !== 'intro' ? 1 : 0);

  return (
    <div className="min-h-screen px-3 py-3 sm:px-6 sm:py-5">
      <div className="mx-auto w-full max-w-[720px]">
        {/* Quiet top wordmark bar */}
        <header className="mb-2 flex flex-wrap items-baseline justify-between gap-x-2 px-1 text-[var(--sleeve-paper)] sm:mb-3 sm:gap-y-2">
          <div className="flex items-baseline gap-2.5">
            <span className="font-display text-lg font-extrabold tracking-tight">
              CueCrate
            </span>
            <span className="text-xs text-[rgba(234,232,225,0.72)]">
              Bring your crate, guess the track
            </span>
          </div>
          {activeCrate && (
            <div className="text-xs tabular-nums text-[rgba(234,232,225,0.74)]">
              Played {activeCrate.stats.played}, won {activeCrate.stats.won}, best streak{' '}
              {activeCrate.stats.bestStreak}
            </div>
          )}
        </header>

        {/* Functional crate divider tabs flush along the top of the sleeve */}
        <CrateTabs
          crates={crates}
          activeCrateId={activeCrateId}
          onSelectCrate={(id) => {
            const target = crates.find((c) => c.id === id);
            if (target && id !== activeCrateId) activateCrate(target);
          }}
          onOpenLoadModal={() => setLoadModalOpen(true)}
        />

        {/* Primary archival record sleeve */}
        <main className="record-sleeve rounded-b-lg">
          {demoUnavailable && (
            <p role="status" className="px-5 py-3 text-sm">
              The demo could not load. You can still use your own crates.
            </p>
          )}
          {isInitializing ? (
            <div className="px-6 py-16 text-sm text-[var(--vinyl-ink-muted)]">
              Opening crate storage...
            </div>
          ) : initError ? (
            <div className="space-y-3 px-6 py-10">
              <p className="font-semibold text-[var(--stylus-red)]">
                Could not start CueCrate
              </p>
              <p className="text-sm text-[var(--vinyl-ink-muted)]">{initError}</p>
            </div>
          ) : !activeCrate ? (
            <div className="space-y-4 px-6 py-12">
              <h1 className="font-display text-2xl font-bold text-[var(--vinyl-ink)]">
                No crates loaded yet
              </h1>
              <p className="max-w-md text-sm text-[var(--vinyl-ink-muted)]">
                Drop a .zip archive containing your audio tracks and a crate.json manifest to start guessing.
              </p>
              <button
                type="button"
                onClick={() => setLoadModalOpen(true)}
                className="rounded-md bg-[var(--obi-cobalt)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--obi-cobalt-hover)]"
              >
                Load your first crate
              </button>
            </div>
          ) : (
            <>
              {/* Compact single-row wrapping sleeve header */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--sleeve-rule)] px-5 py-3 sm:flex-nowrap sm:px-6">
                <div className="flex min-w-0 items-center gap-3.5">
                  {crateCoverUrl && (
                    <img
                      src={crateCoverUrl}
                      alt={`${activeCrate.manifest.name} crate cover`}
                      className="h-12 w-12 shrink-0 rounded border border-[var(--sleeve-rule-strong)] object-cover"
                    />
                  )}
                  <div className="min-w-0">
                    <h1 className="font-display text-[22px] font-bold leading-tight wrap-anywhere text-[var(--vinyl-ink)] sm:truncate sm:text-[23px]">
                      {activeCrate.manifest.name}
                    </h1>
                    {activeCrate.manifest.description && (
                      <p
                        title={activeCrate.manifest.description}
                        className="mt-0.5 line-clamp-2 text-xs text-[var(--vinyl-ink-muted)] sm:line-clamp-1"
                      >
                        {activeCrate.manifest.description}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 sm:shrink-0 sm:flex-nowrap">
                  <div
                    className="inline-flex items-center gap-1.5 rounded-md border border-[var(--sleeve-rule)] bg-[var(--sleeve-inset)] px-2.5 py-1.5 text-xs font-semibold tabular-nums text-[var(--vinyl-ink)]"
                    aria-label={`Current streak ${activeCrate.stats.currentStreak}, best streak ${activeCrate.stats.bestStreak}`}
                  >
                    <Flame
                      className="h-3.5 w-3.5 text-[var(--press-jade)]"
                      aria-hidden="true"
                    />
                    <span>Streak {activeCrate.stats.currentStreak}</span>
                  </div>

                  <button
                    type="button"
                    aria-expanded={filtersOpen}
                    onClick={() => setFiltersOpen((v) => !v)}
                    className={[
                      'inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors',
                      filtersOpen
                        ? 'border-[var(--vinyl-ink)] bg-[var(--vinyl-ink)] text-[var(--sleeve-paper)]'
                        : 'border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-paper)] text-[var(--vinyl-ink)] hover:border-[var(--vinyl-ink)]',
                    ].join(' ')}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Filters & mode</span>
                    {activeFilterCount > 0 && (
                      <span className="rounded bg-[var(--obi-cobalt)] px-1.5 py-0.5 text-[11px] leading-none text-white tabular-nums">
                        {activeFilterCount}
                      </span>
                    )}
                  </button>
                </div>
              </div>

              {/* Inline collapsible Filters & Cue Mode drawer */}
              {filtersOpen && (
                <FilterDrawer
                  cueMode={cueMode}
                  selectedTags={selectedTags}
                  availableTags={availableTags}
                  matchingCount={filteredTracks.length}
                  totalCount={activeCrate.manifest.tracks.length}
                  hasPendingNextRoundChanges={hasPendingNextRoundChanges}
                  onChangeCueMode={handleChangeCueMode}
                  onToggleTag={handleToggleTag}
                  onClearTags={handleClearTags}
                  onApplyNow={() =>
                    startNewRound(
                      activeCrate,
                      cueMode,
                      selectedTags,
                      round?.trackId ?? null,
                    )
                  }
                />
              )}

              {/* Active sleeve body */}
              <div className="space-y-3 px-5 py-3 sm:space-y-4 sm:px-6 sm:py-5">
                {/* Inline warning / skip notice */}
                {(roundNotice || round?.cueWarning) && (
                  <div
                    role="status"
                    className="flex items-start justify-between gap-2.5 rounded-md border border-[var(--artist-ochre)] bg-white px-3.5 py-2.5 text-xs text-[var(--artist-ochre)]"
                  >
                    <div className="flex items-start gap-2">
                      <AlertCircle
                        className="mt-0.5 h-4 w-4 shrink-0"
                        aria-hidden="true"
                      />
                      <span>{roundNotice ?? round?.cueWarning}</span>
                    </div>
                    {roundNotice && (
                      <button
                        type="button"
                        onClick={() => setRoundNotice(null)}
                        className="shrink-0 font-semibold hover:underline"
                      >
                        Dismiss
                      </button>
                    )}
                  </div>
                )}

                {filteredTracks.length === 0 ? (
                  <div className="space-y-3 rounded-md border border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-inset)] p-5">
                    <p className="text-sm font-semibold text-[var(--vinyl-ink)]">
                      No tracks match the selected tags.
                    </p>
                    <p className="text-xs text-[var(--vinyl-ink-muted)]">
                      Reset or adjust your tag filters to continue playing.
                    </p>
                    <button
                      type="button"
                      onClick={handleClearTags}
                      className="inline-flex items-center gap-1.5 rounded-md bg-[var(--obi-cobalt)] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[var(--obi-cobalt-hover)]"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Reset tag filters</span>
                    </button>
                  </div>
                ) : round && activeTrack ? (
                  <>
                    {/* Single bold centerpiece: proportional 6-stage Cue Strip */}
                    <CueStrip
                      effectiveSteps={round.effectiveSteps}
                      stageIndex={round.stageIndex}
                      waveformPeaks={decodedMeta?.waveformPeaks ?? []}
                      playback={playback}
                      isDecoding={isDecoding}
                      disabled={!decodedMeta}
                      cueMode={round.cueMode}
                      clipRegion={decodedMeta?.clipRegion ?? null}
                      isRevealed={round.status !== 'playing'}
                      trackDuration={decodedMeta?.duration ?? null}
                      cueOffset={round.cueOffset}
                      onTogglePlay={handleTogglePlay}
                    />

                    {/* While playing: guess history then search. After the round: the answer comes first */}
                    {round.status === 'playing' ? (
                      <>
                        <GuessBoard
                          guesses={round.guesses}
                          activeStageIndex={round.stageIndex}
                          isPlayingRound
                        />
                        <TrackCombobox
                          key={`${activeCrate.id}:${roundNumber}`}
                          tracks={activeCrate.manifest.tracks}
                          guessedTrackIds={guessedTrackIds}
                          skipIncrement={getNextSkipIncrement(round)}
                          disabled={isDecoding || !decodedMeta}
                          onSubmitGuess={handleSubmitGuess}
                          onSkip={handleSkip}
                        />
                      </>
                    ) : (
                      <>
                        <RevealPanel
                          crateName={activeCrate.manifest.name}
                          track={activeTrack}
                          round={round}
                          stats={activeCrate.stats}
                          coverUrl={coverUrl}
                          trackDuration={decodedMeta?.duration ?? 0}
                          playback={playback}
                          onPlayFull={(pos) =>
                            void engineRef.current?.playFullFrom(pos).catch(() => {
                              setRoundNotice('Could not start playback. Check your browser audio settings and try again.');
                            })
                          }
                          onStopPlayback={() => engineRef.current?.stop()}
                          onNextTrack={handleNextTrack}
                        />
                        <GuessBoard
                          guesses={round.guesses}
                          activeStageIndex={round.stageIndex}
                          isPlayingRound={false}
                        />
                      </>
                    )}
                  </>
                ) : (
                  <div className="space-y-3 rounded-md border border-[var(--sleeve-rule)] bg-[var(--sleeve-inset)] p-5 text-sm text-[var(--vinyl-ink-muted)]">
                    <p>No playable track selected.</p>
                    <button
                      type="button"
                      onClick={handleNextTrack}
                      className="rounded-md bg-[var(--obi-cobalt)] px-3.5 py-2 text-xs font-semibold text-white"
                    >
                      Draw a track
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </main>
      </div>

      {loadModalOpen && (
        <LoadCrateModal
          initialUrl={pendingPackUrl}
          crates={crates}
          onClose={() => {
            setLoadModalOpen(false);
            setPendingPackUrl(null);
          }}
          onImported={handleImportedCrate}
          onDeleted={handleDeletedCrate}
        />
      )}
    </div>
  );
}

export default App;
