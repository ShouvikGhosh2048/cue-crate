import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Flame, FolderPlus, RotateCcw, SlidersHorizontal } from 'lucide-react';
import {
  createEmptyStats,
  type CueMode,
  type DecodedTrackMeta,
  type ImportReport,
  type LoadedCrate,
  type RoundState,
  type TagFilterGroups,
  type TrackItem,
} from './types/crate';
import {
  blobToArrayBuffer,
  CueAudioEngine,
  type PlaybackSnapshot,
} from './audio/engine';
import { extractWaveformPeaks, resolveCueForTrack } from './audio/analysis';
import { parseZipFile } from './lib/zipLoader';
import { ZipImportError, ZipSourceReadError } from './lib/zipParserCore';
import { DEMO_CRATE_ID, fetchDemoCrateZipBlob } from './lib/demoCrate';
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
  canonicalTagGroupsSignature,
  collectCrateTags,
  drawNextTrackId,
  filterTracksByTagGroups,
  normalizeTagGroups,
  tagGroupsEqual,
  updateBoundedShuffleBag,
} from './game/shuffleBag';
import { CueStrip } from './components/CueStrip';
import { FilterDrawer } from './components/FilterDrawer';
import { GuessBoard } from './components/GuessBoard';
import { TrackCombobox } from './components/TrackCombobox';
import { RevealPanel } from './components/RevealPanel';
import { LoadCrateModal } from './components/LoadCrateModal';
import { HomePage } from './components/HomePage';
import { BrandLogo } from './components/BrandLogo';
import { ThemeToggle } from './components/ThemeToggle';
import {
  applyTheme,
  loadInitialTheme,
  type ThemeMode,
} from './lib/theme';

type AppView = 'home' | 'play';

const INITIAL_PLAYBACK: PlaybackSnapshot = {
  isPlaying: false,
  mode: 'idle',
  position: 0,
  duration: 0,
};

function getHashView(): AppView {
  return window.location.hash === '#/play' ? 'play' : 'home';
}

export function App() {
  const engineRef = useRef<CueAudioEngine | null>(null);
  const getEngine = useCallback((): CueAudioEngine => {
    if (!engineRef.current) {
      engineRef.current = new CueAudioEngine();
    }
    return engineRef.current;
  }, []);

  const [theme, setTheme] = useState<ThemeMode>(() => loadInitialTheme());
  const hasManualThemeRef = useRef(false);
  const [view, setView] = useState<AppView>('home');
  const [activeCrate, setActiveCrate] = useState<LoadedCrate | null>(null);

  const [demoLoading, setDemoLoading] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);

  const [cueMode, setCueMode] = useState<CueMode>('intro');
  const [tagGroups, setTagGroups] = useState<TagFilterGroups>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [round, setRound] = useState<RoundState | null>(null);
  const [roundNumber, setRoundNumber] = useState(0);
  const [decodedMeta, setDecodedMeta] = useState<DecodedTrackMeta | null>(null);
  const [isDecoding, setIsDecoding] = useState(false);
  const [roundNotice, setRoundNotice] = useState<string | null>(null);
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [crateCoverUrl, setCrateCoverUrl] = useState<string | null>(null);
  const [playback, setPlayback] = useState<PlaybackSnapshot>(INITIAL_PLAYBACK);

  const [loadModalOpen, setLoadModalOpen] = useState(false);

  const failedDecodeIdsRef = useRef<Set<string>>(new Set());
  const shuffleBagsRef = useRef<Map<string, string[]>>(new Map());
  const demoAbortRef = useRef<AbortController | null>(null);

  const availableTags = useMemo(
    () => (activeCrate ? collectCrateTags(activeCrate.manifest.tracks) : []),
    [activeCrate],
  );

  const filteredTracks = useMemo(
    () =>
      activeCrate
        ? filterTracksByTagGroups(activeCrate.manifest.tracks, tagGroups)
        : [],
    [activeCrate, tagGroups],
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

  const handleChangeTheme = useCallback((next: ThemeMode) => {
    hasManualThemeRef.current = true;
    setTheme(next);
    applyTheme(next);
  }, []);

  // Keep document theme attribute in sync without persisting across reloads
  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  // Follow system color scheme changes unless the user manually chose a theme in this session
  useEffect(() => {
    let mq: MediaQueryList;
    try {
      if (typeof window.matchMedia !== 'function') return;
      mq = window.matchMedia('(prefers-color-scheme: dark)');
    } catch {
      return;
    }

    const onChange = (event: MediaQueryListEvent) => {
      if (!hasManualThemeRef.current) {
        setTheme(event.matches ? 'dark' : 'light');
      }
    };

    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    if (typeof mq.addListener === 'function') {
      mq.addListener(onChange);
      return () => mq.removeListener?.(onChange);
    }
  }, []);

  const cancelPendingDemo = useCallback(() => {
    const pending = demoAbortRef.current;
    demoAbortRef.current = null;
    pending?.abort();
    setDemoLoading(false);
  }, []);

  // Normalize stale #/play hash on fresh mount (session-only crates start empty)
  useEffect(() => {
    if (window.location.hash === '#/play') {
      const url = new URL(window.location.href);
      url.hash = '#/';
      window.history.replaceState({}, '', url.toString());
    }
  }, []);

  // Sync browser Back/Forward with view state, stopping audio on Home and cancelling any pending demo
  useEffect(() => {
    const onHashChange = () => {
      const nextView = getHashView();
      cancelPendingDemo();
      if (nextView === 'home') {
        engineRef.current?.stop();
        setView('home');
      } else {
        setView('play');
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [cancelPendingDemo]);

  const navigateToView = useCallback(
    (nextView: AppView) => {
      if (nextView === 'home') {
        cancelPendingDemo();
        engineRef.current?.stop();
      }
      setView(nextView);

      const targetHash = nextView === 'play' ? '#/play' : '#/';
      if (window.location.hash !== targetHash) {
        const url = new URL(window.location.href);
        url.hash = targetHash;
        window.history.pushState({}, '', url.toString());
      }
    },
    [cancelPendingDemo],
  );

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

  useEffect(() => {
    return () => {
      demoAbortRef.current?.abort();
    };
  }, []);

  // Draw a fresh round for a crate + filter + cue mode
  const startNewRound = useCallback(
    (
      crate: LoadedCrate,
      nextCueMode: CueMode,
      nextTagGroups: TagFilterGroups,
      lastTrackId: string | null,
      excludeIds?: ReadonlySet<string>,
    ) => {
      engineRef.current?.stop({ clearStoppedAt: true });
      setDecodedMeta(null);

      let pool = filterTracksByTagGroups(crate.manifest.tracks, nextTagGroups);
      if (excludeIds && excludeIds.size > 0) {
        pool = pool.filter((t) => !excludeIds.has(t.id));
      }

      if (pool.length === 0) {
        setRound(null);
        return;
      }

      const poolIds = pool.map((t) => t.id);
      const bagKey = canonicalTagGroupsSignature(nextTagGroups);
      const bags = shuffleBagsRef.current;
      const existingBag = bags.get(bagKey) ?? [];
      const { nextTrackId, nextBag } = drawNextTrackId(
        poolIds,
        existingBag,
        lastTrackId,
      );

      if (!nextTrackId) {
        setRound(null);
        return;
      }

      updateBoundedShuffleBag(bags, bagKey, nextBag);
      const fresh = createRound({
        revisionId: crate.revisionId,
        trackId: nextTrackId,
        cueMode: nextCueMode,
        stepDurations: crate.manifest.stepDurations,
        activeTagGroups: nextTagGroups,
      });
      setRoundNumber((n) => n + 1);
      setRound(fresh);
    },
    [],
  );

  // Activate a single crate with a clean session state (nothing cached across reloads)
  const activateCrate = useCallback(
    (crate: LoadedCrate) => {
      engineRef.current?.releaseActiveTrack();
      setDecodedMeta(null);
      setCoverUrl(null);
      failedDecodeIdsRef.current.clear();
      shuffleBagsRef.current.clear();
      setRoundNotice(null);
      setFiltersOpen(false);
      setActiveCrate(crate);

      const initialCueMode = crate.manifest.defaultCueMode;
      setCueMode(initialCueMode);
      setTagGroups([]);
      startNewRound(crate, initialCueMode, [], null);
    },
    [startNewRound],
  );

  // Load crate-level cover art (never spoils individual tracks)
  const activeCrateIdForCover = activeCrate?.id;
  const activeCrateRevForCover = activeCrate?.revisionId;
  const activeCrateCoverPath = activeCrate?.manifest.cover;
  const activeCrateSourceForCover = activeCrate?.source;

  useEffect(() => {
    setCrateCoverUrl(null);
    if (!activeCrateSourceForCover || !activeCrateCoverPath) {
      return;
    }

    let cancelled = false;
    let objectUrl: string | null = null;

    void activeCrateSourceForCover
      .readBlob(activeCrateCoverPath)
      .then((blob) => {
        if (cancelled || !blob) return;
        objectUrl = URL.createObjectURL(blob);
        setCrateCoverUrl(objectUrl);
      })
      .catch(() => {}); // Artwork is optional.

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [
    activeCrateIdForCover,
    activeCrateRevForCover,
    activeCrateCoverPath,
    activeCrateSourceForCover,
  ]);

  // Update in-memory streak strictly once when a round finishes (not persisted across reloads)
  useEffect(() => {
    if (!round || !activeCrate) return;
    if (round.status === 'playing' || round.statsRecorded) return;

    const won = round.status === 'won';

    setRound((prev) => (prev ? markStatsRecorded(prev) : prev));
    setActiveCrate((prev) => {
      if (!prev || prev.id !== activeCrate.id) return prev;
      return {
        ...prev,
        stats: {
          currentStreak: won ? prev.stats.currentStreak + 1 : 0,
        },
      };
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

    const skipUnplayableTrack = (reason: 'damaged' | 'decode') => {
      failedDecodeIdsRef.current.add(activeTrack.id);
      const remainingPool = filterTracksByTagGroups(
        activeCrate.manifest.tracks,
        tagGroups,
      ).filter((t) => !failedDecodeIdsRef.current.has(t.id));

      if (remainingPool.length > 0) {
        setRoundNotice(
          reason === 'damaged'
            ? `Skipped "${activeTrack.title}": its file in the .zip is damaged. Streak unaffected.`
            : `Skipped "${activeTrack.title}": this browser can't decode it. Streak unaffected.`,
        );
        startNewRound(
          activeCrate,
          cueMode,
          tagGroups,
          activeTrack.id,
          failedDecodeIdsRef.current,
        );
      } else {
        setRoundNotice(
          reason === 'damaged'
            ? 'None of these tracks could be read from this .zip. Load it again or check the archive.'
            : 'None of these tracks could be decoded. Try MP3, WAV, OGG, or M4A.',
        );
        setRound(null);
      }
    };

    const loadActiveTrackAudio = async () => {
      setIsDecoding(true);
      setDecodedMeta(null);
      setCoverUrl(null);

      // Step 1: Read audio bytes lazily from the .zip source (distinct from codec decode)
      let audioBytes: ArrayBuffer;
      try {
        const audioBlob = await activeCrate.source.readBlob(activeTrack.file);
        if (cancelled) return;
        if (!audioBlob) {
          skipUnplayableTrack('damaged');
          setIsDecoding(false);
          return;
        }
        // Read stored/deflated Blob bytes here so NotReadableError stays a source-read error, not a codec error
        audioBytes = await blobToArrayBuffer(audioBlob);
        if (cancelled) return;
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ZipImportError) {
          skipUnplayableTrack('damaged');
          setIsDecoding(false);
          return;
        }
        const message =
          err instanceof ZipSourceReadError
            ? err.message
            : 'Could not read the .zip. If it moved or changed, load it again.';
        setRoundNotice(message);
        setIsDecoding(false);
        return;
      }

      // Step 2: Decode audio with Web Audio API
      try {
        const trackKey = `${activeCrate.id}::${activeCrate.revisionId}::${activeTrack.id}`;
        const audioBuffer = await engine.decodeTrack(trackKey, audioBytes);

        if (cancelled || !audioBuffer) return;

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

        // Load optional track-specific cover lazily (RevealPanel falls back to crateCoverUrl)
        const coverPath = activeTrack.cover;
        if (coverPath) {
          const coverBlob = await activeCrate.source
            .readBlob(coverPath)
            .catch(() => null);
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
          if (
            !prev ||
            prev.trackId !== activeTrack.id ||
            prev.revisionId !== activeCrate.revisionId ||
            prev.cueMode !== roundCueMode
          ) {
            return prev;
          }
          return applyDecodedCue(prev, {
            cueOffset: resolved.cueOffset,
            cueWarning: resolved.cueWarning,
            effectiveSteps: resolved.effectiveSteps,
          });
        });
      } catch {
        if (cancelled) return;
        skipUnplayableTrack('decode');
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
  }, [activeCrate?.id, activeCrate?.revisionId, roundTrackId, roundCueMode, roundNumber]);

  const handleTogglePlay = useCallback(() => {
    const engine = engineRef.current;
    if (!engine || !round || !decodedMeta) return;

    if (playback.isPlaying && playback.mode === 'snippet') {
      engine.stop();
      return;
    }

    const allowedDuration =
      round.status !== 'playing'
        ? round.effectiveSteps[5]
        : getUnlockedDuration(round);
    const offset = round.cueOffset ?? decodedMeta.cueOffset;
    void engine.playSnippet(offset, allowedDuration).catch(() => {
      setRoundNotice(
        'Could not start playback. Check your audio settings and retry.',
      );
    });
  }, [round, decodedMeta, playback.isPlaying, playback.mode]);

  // Global Spacebar shortcut to play/stop audio cue while round is active
  // (RevealPanel owns Spacebar playback when round is revealed so it resumes from pausedPos.)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        view !== 'play' ||
        loadModalOpen ||
        !round ||
        round.status !== 'playing' ||
        !decodedMeta
      ) {
        return;
      }
      if (event.code !== 'Space' || event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target) {
        const comboboxAllowsSpace =
          target.tagName === 'INPUT' &&
          target.getAttribute('role') === 'combobox' &&
          ((target as HTMLInputElement).value === '' ||
            target.dataset.locked !== undefined);
        if (
          !comboboxAllowsSpace &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'BUTTON' ||
            target.isContentEditable)
        ) {
          return;
        }
      }
      event.preventDefault();
      if (!event.repeat) handleTogglePlay();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    view,
    loadModalOpen,
    round,
    decodedMeta,
    handleTogglePlay,
  ]);

  const handleOpenLoadModal = useCallback(() => {
    cancelPendingDemo();
    setLoadModalOpen(true);
  }, [cancelPendingDemo]);

  const openCrate = useCallback(
    (loaded: LoadedCrate) => {
      activateCrate(loaded);
      navigateToView('play');
    },
    [activateCrate, navigateToView],
  );

  const handleTryDemo = async () => {
    if (demoLoading) return;
    if (activeCrate?.id === DEMO_CRATE_ID) {
      navigateToView('play');
      return;
    }

    setDemoError(null);
    setDemoLoading(true);
    const controller = new AbortController();
    demoAbortRef.current = controller;

    try {
      const demoBlob = await fetchDemoCrateZipBlob(controller.signal);
      if (controller.signal.aborted || demoAbortRef.current !== controller) return;
      const parsed = await parseZipFile(
        demoBlob,
        'Classical Masterworks (Demo).zip',
        undefined,
        controller.signal,
      );
      const demoCrate: LoadedCrate = {
        id: DEMO_CRATE_ID,
        revisionId: `rev-demo-${Date.now()}`,
        manifest: parsed.manifest,
        stats: createEmptyStats(),
        source: parsed.source,
      };
      if (controller.signal.aborted || demoAbortRef.current !== controller) return;
      openCrate(demoCrate);
    } catch (err) {
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        controller.signal.aborted ||
        demoAbortRef.current !== controller
      ) {
        return;
      }
      setDemoError(
        err instanceof Error
          ? err.message
          : 'Could not open the demo. Load your own .zip instead.',
      );
    } finally {
      if (demoAbortRef.current === controller) {
        demoAbortRef.current = null;
        setDemoLoading(false);
      }
    }
  };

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
      tagGroups,
      round?.trackId ?? null,
    );
  };

  const handleChangeCueMode = (nextMode: CueMode) => {
    if (!activeCrate || nextMode === cueMode) return;
    setCueMode(nextMode);

    if (!round || (round.status === 'playing' && round.guesses.length === 0)) {
      startNewRound(activeCrate, nextMode, tagGroups, null);
    }
  };

  const handleChangeTagGroups = (rawNextGroups: TagFilterGroups) => {
    if (!activeCrate) return;
    const nextGroups = normalizeTagGroups(rawNextGroups);
    setTagGroups(nextGroups);

    // Never wipe an in-progress round with guesses while assembling an AND filter
    if (!round || (round.status === 'playing' && round.guesses.length === 0)) {
      startNewRound(activeCrate, cueMode, nextGroups, null);
    }
  };

  const handleClearTags = () => {
    handleChangeTagGroups([]);
  };

  const handleImportedCrate = (loaded: LoadedCrate, _report: ImportReport) => {
    cancelPendingDemo();
    openCrate(loaded);
  };

  const hasPendingNextRoundChanges = Boolean(
    round &&
      round.status === 'playing' &&
      round.guesses.length > 0 &&
      (round.cueMode !== cueMode ||
        !tagGroupsEqual(round.activeTagGroups, tagGroups)),
  );

  const selectedTagCount = tagGroups.reduce((sum, g) => sum + g.length, 0);
  const activeFilterCount = selectedTagCount + (cueMode !== 'intro' ? 1 : 0);

  return (
    <>
      {view === 'home' ? (
        <HomePage
          theme={theme}
          onChangeTheme={handleChangeTheme}
          activeCrate={activeCrate}
          demoLoading={demoLoading}
          demoError={demoError}
          onTryDemo={() => void handleTryDemo()}
          onOpenLoadModal={handleOpenLoadModal}
          onResumeCrate={() => {
            cancelPendingDemo();
            if (activeCrate) {
              navigateToView('play');
            }
          }}
        />
      ) : (
        <div
          className="min-h-screen px-3 py-4 sm:px-6 sm:py-6"
          onClick={(e) => {
            // Release focus after pointer clicks on buttons (e.g. Skip) so Spacebar plays the cue instead of re-clicking Skip
            if (e.detail > 0) {
              (e.target as HTMLElement).closest('button')?.blur();
            }
          }}
        >
          <div className="mx-auto w-full max-w-[740px]">
            {/* Quiet top wordmark bar */}
            <header className="mb-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-0.5 text-[var(--felt-ink)] sm:mb-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <BrandLogo asButton onClick={() => navigateToView('home')} />
                <span className="hidden text-xs font-medium text-[var(--felt-ink-muted)] sm:inline">
                  Bring your crate, guess the track
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <ThemeToggle theme={theme} onChange={handleChangeTheme} />
              </div>
            </header>

            {/* Primary archival record sleeve */}
            <main className="record-sleeve rounded-lg">
              {!activeCrate ? (
                <div className="space-y-4 px-6 py-12">
                  <h1 className="font-display text-2xl font-bold text-[var(--vinyl-ink)]">
                    No crates open
                  </h1>
                  <p className="max-w-md text-sm text-[var(--vinyl-ink-muted)]">
                    Load a .zip crate or try the demo.
                  </p>
                  <div className="flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      onClick={handleOpenLoadModal}
                      className="rounded-md bg-[var(--obi-cobalt)] px-4 py-2 text-sm font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--obi-cobalt-hover)]"
                    >
                      Load crate
                    </button>
                    <button
                      type="button"
                      disabled={demoLoading}
                      onClick={() => void handleTryDemo()}
                      className="rounded-md border border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-paper)] px-4 py-2 text-sm font-medium text-[var(--vinyl-ink)] hover:border-[var(--vinyl-ink)]"
                    >
                      {demoLoading ? 'Opening demo…' : 'Try demo crate'}
                    </button>
                  </div>
                  {demoError && (
                    <p
                      role="alert"
                      className="rounded-md border border-[var(--stylus-red)] bg-[var(--surface-elevated)] px-3.5 py-2.5 text-xs font-medium text-[var(--stylus-red)]"
                    >
                      {demoError}
                    </p>
                  )}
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

                    <div className="flex flex-wrap items-center gap-2 sm:shrink-0 sm:flex-nowrap">
                      <div
                        className={[
                          'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-semibold tabular-nums',
                          activeCrate.stats.currentStreak > 0
                            ? 'border-[var(--artist-ochre)]/35 bg-[var(--ochre-wash)] text-[var(--vinyl-ink)]'
                            : 'border-[var(--sleeve-rule)] bg-[var(--sleeve-inset)] text-[var(--vinyl-ink-muted)]',
                        ].join(' ')}
                      >
                        <Flame
                          className={[
                            'h-3.5 w-3.5',
                            activeCrate.stats.currentStreak > 0
                              ? 'text-[var(--artist-ochre)]'
                              : 'text-[var(--vinyl-ink-muted)]',
                          ].join(' ')}
                          aria-hidden="true"
                        />
                        <span>Streak {activeCrate.stats.currentStreak}</span>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          aria-expanded={filtersOpen}
                          aria-controls={filtersOpen ? 'crate-filter-drawer' : undefined}
                          onClick={() => setFiltersOpen((v) => !v)}
                          className={[
                            'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-semibold transition-colors',
                            filtersOpen
                              ? 'border-[var(--vinyl-ink)] bg-[var(--vinyl-ink)] text-[var(--sleeve-paper)]'
                              : 'border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-paper)] text-[var(--vinyl-ink)] hover:border-[var(--vinyl-ink)]',
                          ].join(' ')}
                        >
                          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Filters & mode</span>
                          {activeFilterCount > 0 && (
                            <span className="rounded bg-[var(--obi-cobalt)] px-1.5 py-0.5 text-[11px] font-bold leading-none text-[var(--btn-primary-fg)] tabular-nums">
                              {activeFilterCount}
                            </span>
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={handleOpenLoadModal}
                          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-paper)] px-2.5 py-1.5 text-xs font-semibold text-[var(--vinyl-ink)] transition-colors hover:border-[var(--vinyl-ink)]"
                        >
                          <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Load crate</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Quiet summary bar when filters/mode are active and drawer is collapsed */}
                  {!filtersOpen && activeFilterCount > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--sleeve-rule)] bg-[var(--sleeve-inset)] px-5 py-2 text-xs text-[var(--vinyl-ink-muted)] sm:px-6">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        {cueMode !== 'intro' && (
                          <span>
                            Mode:{' '}
                            <strong className="font-semibold text-[var(--vinyl-ink)]">
                              {cueMode === 'random' ? 'Random clip' : 'Custom cue'}
                            </strong>
                          </span>
                        )}
                        {tagGroups.length > 0 && (
                          <span>
                            Tags:{' '}
                            <strong className="font-semibold text-[var(--vinyl-ink)]">
                              {tagGroups
                                .map((g) =>
                                  tagGroups.length > 1 || g.length > 1
                                    ? `(${g.join(' OR ')})`
                                    : g[0],
                                )
                                .join(' AND ')}
                            </strong>
                          </span>
                        )}
                        <span className="tabular-nums">
                          {filteredTracks.length} of {activeCrate.manifest.tracks.length}{' '}
                          tracks
                        </span>
                      </div>
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => setFiltersOpen(true)}
                          className="font-semibold text-[var(--accent-text)] hover:underline"
                        >
                          Edit
                        </button>
                        {tagGroups.length > 0 && (
                          <button
                            type="button"
                            onClick={handleClearTags}
                            className="font-medium text-[var(--vinyl-ink-muted)] hover:text-[var(--vinyl-ink)] hover:underline"
                          >
                            Reset tags
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Inline collapsible Filters & Cue Mode drawer */}
                  {filtersOpen && (
                    <FilterDrawer
                      id="crate-filter-drawer"
                      key={activeCrate.id}
                      cueMode={cueMode}
                      tagGroups={tagGroups}
                      availableTags={availableTags}
                      matchingCount={filteredTracks.length}
                      totalCount={activeCrate.manifest.tracks.length}
                      hasPendingNextRoundChanges={hasPendingNextRoundChanges}
                      onChangeCueMode={handleChangeCueMode}
                      onChangeTagGroups={handleChangeTagGroups}
                      onClearTags={handleClearTags}
                      onApplyNow={() =>
                        startNewRound(
                          activeCrate,
                          cueMode,
                          tagGroups,
                          round?.trackId ?? null,
                        )
                      }
                    />
                  )}

                  {/* Active sleeve body */}
                  <div className="space-y-3 px-5 py-3 sm:space-y-4 sm:px-6 sm:py-5">
                    {(roundNotice || round?.cueWarning) && (
                      <div
                        role="status"
                        className="flex items-start justify-between gap-2.5 rounded-md border border-[var(--artist-ochre)] bg-[var(--surface-elevated)] px-3.5 py-2.5 text-xs text-[var(--artist-ochre)]"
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

                    {!round && filteredTracks.length === 0 ? (
                      <div className="space-y-3 rounded-md border border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-inset)] p-5">
                        <p className="text-sm font-semibold text-[var(--vinyl-ink)]">
                          No tracks match these tags.
                        </p>
                        <p className="text-xs text-[var(--vinyl-ink-muted)]">
                          Remove a tag or reset to keep playing.
                        </p>
                        <button
                          type="button"
                          onClick={handleClearTags}
                          className="inline-flex items-center gap-1.5 rounded-md bg-[var(--obi-cobalt)] px-3.5 py-2 text-xs font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--obi-cobalt-hover)]"
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Reset tags</span>
                        </button>
                      </div>
                    ) : round && activeTrack ? (
                      <>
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
                          wonRound={round.status === 'won'}
                          trackDuration={decodedMeta?.duration ?? null}
                          cueOffset={round.cueOffset}
                          onTogglePlay={handleTogglePlay}
                        />

                        {round.status === 'playing' ? (
                          <>
                            <GuessBoard
                              guesses={round.guesses}
                              activeStageIndex={round.stageIndex}
                              isPlayingRound
                              effectiveSteps={round.effectiveSteps}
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
                              coverUrl={coverUrl ?? crateCoverUrl}
                              trackDuration={decodedMeta?.duration ?? 0}
                              playback={playback}
                              shortcutsDisabled={loadModalOpen}
                              onPlayFull={(pos) =>
                                void engineRef.current?.playFullFrom(pos).catch(() => {
                                  setRoundNotice(
                                    'Could not start playback. Check your audio settings and retry.',
                                  );
                                })
                              }
                              onStopPlayback={() => engineRef.current?.stop()}
                              onNextTrack={handleNextTrack}
                            />
                            <GuessBoard
                              guesses={round.guesses}
                              activeStageIndex={round.stageIndex}
                              isPlayingRound={false}
                              effectiveSteps={round.effectiveSteps}
                            />
                          </>
                        )}
                      </>
                    ) : (
                      <div className="space-y-3 rounded-md border border-[var(--sleeve-rule)] bg-[var(--sleeve-inset)] p-5 text-sm text-[var(--vinyl-ink-muted)]">
                        <p>No track ready.</p>
                        <button
                          type="button"
                          onClick={handleNextTrack}
                          className="rounded-md bg-[var(--obi-cobalt)] px-3.5 py-2 text-xs font-semibold text-[var(--btn-primary-fg)]"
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
        </div>
      )}

      {loadModalOpen && (
        <LoadCrateModal
          onClose={() => setLoadModalOpen(false)}
          onImported={handleImportedCrate}
        />
      )}
    </>
  );
}

export default App;
