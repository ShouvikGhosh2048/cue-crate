import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { zipSync } from 'fflate';
import { App } from '../../App';
import { CueAudioEngine } from '../../audio/engine';
import { LoadCrateModal } from '../LoadCrateModal';
import { RevealPanel } from '../RevealPanel';
import { TrackCombobox } from '../TrackCombobox';
import { DEFAULT_ZIP_LIMITS } from '../../lib/zipParserCore';
import {
  createEmptyStats,
  DEFAULT_STEP_DURATIONS,
  type RoundState,
  type TrackItem,
} from '../../types/crate';

class MockAudioBufferSourceNode {
  buffer: AudioBuffer | null = null;
  onended: (() => void) | null = null;
  connect = vi.fn();
  disconnect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
}

class MockGainNode {
  gain = {
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
  };
  connect = vi.fn();
  disconnect = vi.fn();
}

class MockAudioContext {
  state: AudioContextState = 'running';
  currentTime = 0;
  destination = {};
  resume = vi.fn(async () => {
    this.state = 'running';
  });
  close = vi.fn(async () => {});
  createBufferSource = vi.fn(() => new MockAudioBufferSourceNode());
  createGain = vi.fn(() => new MockGainNode());
  decodeAudioData = vi.fn(async () => {
    const samples = new Float32Array(22050 * 18).fill(0.35);
    return {
      duration: 18,
      sampleRate: 22050,
      numberOfChannels: 1,
      length: samples.length,
      getChannelData: () => samples,
    } as unknown as AudioBuffer;
  });
}

describe('CueCrate App integration', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, '', '/');

    const demoZip = readFileSync(resolve(process.cwd(), 'public/demo-crate.zip'));
    const demoBuf = demoZip.buffer.slice(
      demoZip.byteOffset,
      demoZip.byteOffset + demoZip.byteLength,
    );
    fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      blob: async () => new Blob([demoBuf.slice(0)], { type: 'application/zip' }),
      arrayBuffer: async () => demoBuf.slice(0),
    }));
    vi.stubGlobal('fetch', fetchMock);
    Object.defineProperty(window, 'AudioContext', {
      writable: true,
      value: MockAudioContext,
    });
  });

  it('lands on the homepage without fetching the demo, previews the agent prompt, and opens the demo on click', async () => {
    const user = userEvent.setup();
    render(<App />);

    // Homepage renders without fetching demo-crate.zip eagerly
    expect(
      screen.getByRole('heading', {
        name: /Guess your own music library, one cue at a time/i,
      }),
    ).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();

    // Single-icon theme toggle falls back to light when system has no dark preference, switches cleanly in memory, and writes nothing to localStorage
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(window.localStorage.length).toBe(0);
    await user.click(screen.getByRole('button', { name: /Switch to dark mode/i }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.length).toBe(0);
    await user.click(screen.getByRole('button', { name: /Switch to light mode/i }));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(window.localStorage.length).toBe(0);

    // Top CTA Copy agent prompt copies prompt cleanly (or falls back gracefully)
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    await user.click(screen.getByRole('button', { name: /Copy agent prompt/i }));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('button', { name: /Copied prompt/i }),
    ).toBeInTheDocument();

    // Preview self-contained AI agent prompt
    await user.click(screen.getByRole('button', { name: /Preview prompt/i }));
    expect(screen.getByText(/Build a CueCrate \.zip music pack/i)).toBeInTheDocument();

    // Clicking Try demo crate fetches demo-crate.zip and enters Play view
    await user.click(screen.getByRole('button', { name: /Try demo crate/i }));

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: /Classical Masterworks \(Demo\)/i }),
      ).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // No crate tabs, no "won / best streak" readout, and Load crate sits beside Filters & mode
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByText(/best streak/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\d+\/\d+\s+won/i)).not.toBeInTheDocument();
    const filtersBtn = screen.getByRole('button', { name: /Filters & mode/i });
    const loadCrateBtn = screen.getByRole('button', { name: /^Load crate$/i });
    expect(filtersBtn.parentElement).toBe(loadCrateBtn.parentElement);

    // Wait for active track decoding so Play/Skip become enabled
    const playBtn = await waitFor(
      () => {
        const btn = screen.getByRole('button', { name: /Play 1s audio cue/i });
        expect(btn).toBeEnabled();
        return btn;
      },
      { timeout: 5_000 },
    );

    await user.click(playBtn);
    expect(
      screen.getByRole('button', { name: /Stop cue playback/i }),
    ).toBeInTheDocument();

    // Open Filters & mode drawer and build an AND group filter
    await user.click(screen.getByRole('button', { name: /Filters & mode/i }));
    expect(screen.getByRole('radio', { name: 'Random clip' })).toBeInTheDocument();
    const classicalBtn = screen.getByRole('button', { name: /^classical\s+\d+$/i });
    await user.click(classicalBtn);
    expect(screen.getByRole('button', { name: /AND group/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /AND group/i }));
    expect(screen.getByText(/Pick a tag below/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Reset tags/i }));

    // Wait for track ready after filter reset, then skip 6 times to reveal
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Skip \(/i })).toBeEnabled();
    });
    for (let i = 0; i < 5; i++) {
      await user.click(screen.getByRole('button', { name: /Skip \(/i }));
    }
    await user.click(screen.getByRole('button', { name: /Give up/i }));

    expect(screen.getByText(/Out of guesses/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Copy result/i })).toBeInTheDocument();

    // Nothing is cached in localStorage during gameplay
    expect(window.localStorage.length).toBe(0);

    await user.click(screen.getByRole('button', { name: /Next track/i }));
    await waitFor(() => {
      expect(screen.getByRole('combobox')).toBeInTheDocument();
    });

    // Clicking the CueCrate wordmark returns to Home with a Resume button (without re-fetching demo)
    await user.click(screen.getByRole('button', { name: /^CueCrate$/i }));
    expect(
      screen.getByRole('button', { name: /Resume Classical Masterworks/i }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Try demo crate/i }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  }, 15_000);

  it('supports WAI-ARIA combobox search and selection after opening the demo', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: /Try demo crate/i }));

    const combo = await waitFor(() => {
      const input = screen.getByRole('combobox');
      expect(input).toBeEnabled();
      return input;
    });

    await user.click(combo);
    await user.type(combo, 'Mozart');

    const listbox = screen.getByRole('listbox');
    expect(listbox).toBeInTheDocument();
    const options = screen.getAllByRole('option');
    expect(options.length).toBeGreaterThanOrEqual(2);

    await user.keyboard('{ArrowDown}{Enter}');
    await user.click(screen.getByRole('button', { name: /Guess track/i }));

    expect(
      screen.getByText(/Correct|Right artist|Miss/i),
    ).toBeInTheDocument();
  });

  it('cancels pending playback when a track is released during audio resume', async () => {
    const engine = new CueAudioEngine();
    await engine.decodeTrack('one', new Blob(['test']));
    const pending = engine.playSnippet(0, 1);
    engine.releaseActiveTrack();
    await pending;
    expect(engine.getSnapshot().isPlaying).toBe(false);
    engine.dispose();
  });

  it('captures audio-clock stoppedAt when full playback ends without animation frames (hidden tab)', async () => {
    let createdCtx: MockAudioContext | null = null;
    let createdSource: MockAudioBufferSourceNode | null = null;
    class TrackingAudioContext extends MockAudioContext {
      constructor() {
        super();
        createdCtx = this;
        this.createBufferSource = vi.fn(() => {
          createdSource = new MockAudioBufferSourceNode();
          return createdSource;
        });
      }
    }
    Object.defineProperty(window, 'AudioContext', {
      writable: true,
      value: TrackingAudioContext,
    });
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation(() => 1);

    try {
      const engine = new CueAudioEngine();
      await engine.decodeTrack('hidden-tab-track', new Blob(['test']));
      await engine.playFullFrom(15);

      // Simulate hidden tab: audio clock advances to end (18s) with zero rAF ticks
      createdCtx!.currentTime = 3;
      createdSource!.onended?.();

      const snap = engine.getSnapshot();
      expect(snap.isPlaying).toBe(false);
      expect(snap.stoppedAt).toBe(18);

      // Repeat stop() while idle does not overwrite stoppedAt
      engine.stop();
      expect(engine.getSnapshot().stoppedAt).toBe(18);
      engine.dispose();
    } finally {
      rafSpy.mockRestore();
    }
  });

  it('rejects oversized local files before reading their contents', () => {
    const read = vi.fn();
    render(
      <LoadCrateModal
        onClose={vi.fn()}
        onImported={vi.fn()}
      />,
    );
    fireEvent.drop(screen.getByText(/Drop a .zip archive/), {
      dataTransfer: {
        files: [
          {
            size: DEFAULT_ZIP_LIMITS.maxCompressedBytes + 1,
            arrayBuffer: read,
            slice: read,
          },
        ],
      },
    });
    expect(screen.getByRole('alert')).toHaveTextContent(/compressed size limit/);
    expect(read).not.toHaveBeenCalled();
  });

  it('skips a damaged zip entry instead of leaving the round stuck', async () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const audioBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x01, 0x02, 0x03, 0x04]);
    const zip = zipSync(
      {
        'crate.json': enc(
          JSON.stringify({
            name: 'Damaged Entry Crate',
            tracks: [
              { file: 'bad.mp3', title: 'Bad Track', artist: 'Artist A' },
              { file: 'good.mp3', title: 'Good Track', artist: 'Artist B' },
            ],
          }),
        ),
        'bad.mp3': audioBytes,
        'good.mp3': audioBytes,
      },
      { level: 0 },
    );

    // Corrupt local file header signature for bad.mp3 (second LFH)
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    let badLfhOffset = -1;
    const eocd = zip.byteLength - 22;
    let cursor = dv.getUint32(eocd + 16, true);
    const cdEnd = cursor + dv.getUint32(eocd + 12, true);
    while (cursor < cdEnd) {
      const nameLen = dv.getUint16(cursor + 28, true);
      const extraLen = dv.getUint16(cursor + 30, true);
      const commentLen = dv.getUint16(cursor + 32, true);
      const name = new TextDecoder().decode(zip.subarray(cursor + 46, cursor + 46 + nameLen));
      if (name === 'bad.mp3') {
        badLfhOffset = dv.getUint32(cursor + 42, true);
      }
      cursor += 46 + nameLen + extraLen + commentLen;
    }
    expect(badLfhOffset).toBeGreaterThan(0);
    zip[badLfhOffset] = 0x00; // corrupt LFH magic

    // Force shuffle to pick bad.mp3 first
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.99);
    try {
      const user = userEvent.setup();
      render(<App />);
      await user.click(screen.getByRole('button', { name: /Load your crate/i }));

      const file = new File([zip as BlobPart], 'damaged.zip', { type: 'application/zip' });
      fireEvent.drop(screen.getByText(/Drop a .zip archive/), {
        dataTransfer: { files: [file] },
      });

      await waitFor(
        () => {
          expect(screen.getByRole('heading', { name: /Damaged Entry Crate/i })).toBeInTheDocument();
          expect(screen.getByRole('button', { name: /Play 1s audio cue/i })).toBeEnabled();
        },
        { timeout: 5_000 },
      );
      expect(screen.getByText(/its file in the \.zip is damaged/i)).toBeInTheDocument();
    } finally {
      randomSpy.mockRestore();
    }
  });

  it('aborts a slow demo fetch when the user imports their own crate first', async () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const userZip = zipSync(
      {
        'crate.json': enc(
          JSON.stringify({
            name: 'User Custom Crate',
            tracks: [{ file: 'u.mp3', title: 'User Song', artist: 'User Artist' }],
          }),
        ),
        'u.mp3': new Uint8Array([1, 2, 3, 4]),
      },
      { level: 0 },
    );

    const demoZip = readFileSync(resolve(process.cwd(), 'public/demo-crate.zip'));
    const demoBuf = demoZip.buffer.slice(
      demoZip.byteOffset,
      demoZip.byteOffset + demoZip.byteLength,
    );

    let resolveDemoFetch!: () => void;
    let demoAborted = false;
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        demoAborted = true;
      });
      // Intentionally do NOT reject on abort so resolving later independently tests post-abort guards
      return new Promise((resolveFetch) => {
        resolveDemoFetch = () => {
          resolveFetch({
            ok: true,
            status: 200,
            blob: async () => new Blob([demoBuf.slice(0)], { type: 'application/zip' }),
          });
        };
      });
    });

    const user = userEvent.setup();
    render(<App />);

    // Start slow demo download
    await user.click(screen.getByRole('button', { name: /Try demo crate/i }));

    // While demo is in-flight, load a local crate instead
    await user.click(screen.getByRole('button', { name: /Load your crate/i }));
    const file = new File([userZip as BlobPart], 'user.zip', { type: 'application/zip' });
    fireEvent.drop(screen.getByText(/Drop a .zip archive/), {
      dataTransfer: { files: [file] },
    });

    await waitFor(
      () => {
        expect(screen.getByRole('heading', { name: /User Custom Crate/i })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Play 1s audio cue/i })).toBeEnabled();
      },
      { timeout: 5_000 },
    );
    expect(demoAborted).toBe(true);

    // Even if a fetch implementation ignores AbortSignal and resolves afterwards, user crate stays active
    await act(async () => {
      resolveDemoFetch();
      await Promise.resolve();
    });
    expect(screen.getByRole('heading', { name: /User Custom Crate/i })).toBeInTheDocument();
  });

  it('submits the highlighted combobox match on Guess track and toggles RevealPanel with Space', async () => {
    const tracks: TrackItem[] = [
      { id: '1', file: '1.mp3', title: 'Alpha', artist: 'Band', tags: [], aliases: [] },
      { id: '2', file: '2.mp3', title: 'Alpha Two', artist: 'Band', tags: [], aliases: [] },
      { id: '3', file: '3.mp3', title: 'Alpha Three', artist: 'Band', tags: [], aliases: [] },
    ];
    const onSubmitGuess = vi.fn();
    const user = userEvent.setup();
    const { unmount } = render(
      <TrackCombobox
        tracks={tracks}
        guessedTrackIds={new Set()}
        skipIncrement={1}
        disabled={false}
        onSubmitGuess={onSubmitGuess}
        onSkip={vi.fn()}
      />,
    );

    const input = screen.getByRole('combobox');
    await user.click(input);
    await user.type(input, 'Alpha');
    // Match order: Alpha (exact), Alpha Three, Alpha Two -> 2x ArrowDown highlights index 2 (Alpha Two)
    await user.keyboard('{ArrowDown}{ArrowDown}');
    await user.click(screen.getByRole('button', { name: /Guess track/i }));
    expect(onSubmitGuess).toHaveBeenCalledWith(tracks[1]);
    unmount();

    // RevealPanel Spacebar and seeking
    const onPlayFull = vi.fn();
    const onStopPlayback = vi.fn();
    const revealRound: RoundState = {
      revisionId: 'r1',
      trackId: '1',
      cueMode: 'intro',
      cueOffset: 0,
      cueWarning: null,
      effectiveSteps: DEFAULT_STEP_DURATIONS,
      stageIndex: 0,
      guesses: [
        {
          kind: 'guess',
          stageIndex: 0,
          trackId: '1',
          title: 'Alpha',
          artist: 'Band',
          outcome: 'exact',
        },
      ],
      status: 'won',
      statsRecorded: true,
      activeTagGroups: [],
    };
    render(
      <RevealPanel
        crateName="Test"
        track={tracks[0]!}
        round={revealRound}
        stats={createEmptyStats()}
        coverUrl={null}
        trackDuration={30}
        playback={{ isPlaying: false, mode: 'idle', position: 0, duration: 30, stoppedAt: null }}
        onPlayFull={onPlayFull}
        onStopPlayback={onStopPlayback}
        onNextTrack={vi.fn()}
      />,
    );

    const slider = screen.getByRole('slider', { name: /Seek revealed track/i });
    fireEvent.change(slider, { target: { value: '12' } });
    expect(onPlayFull).toHaveBeenCalledTimes(1);
    expect(onPlayFull).toHaveBeenLastCalledWith(12);

    fireEvent.keyDown(window, { code: 'Space', key: ' ' });
    expect(onPlayFull).toHaveBeenCalledTimes(2);
    expect(onPlayFull).toHaveBeenLastCalledWith(12);
  });

  it('caches nothing on direct same-crate reload and replaces the single active crate via the in-game Load crate button', async () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const makeZip = (name: string, trackTitle: string) =>
      zipSync(
        {
          'crate.json': enc(
            JSON.stringify({
              name,
              tracks: [{ file: 'a.mp3', title: trackTitle, artist: 'Artist' }],
            }),
          ),
          'a.mp3': new Uint8Array([1, 2, 3, 4]),
        },
        { level: 0 },
      );

    const user = userEvent.setup();
    const firstRender = render(<App />);

    // Load Crate A and skip once
    await user.click(screen.getByRole('button', { name: /Load your crate/i }));
    fireEvent.drop(screen.getByText(/Drop a .zip archive/), {
      dataTransfer: {
        files: [new File([makeZip('Crate A', 'Track A') as BlobPart], 'a.zip', { type: 'application/zip' })],
      },
    });

    const skipBtn = await waitFor(() => {
      const btn = screen.getByRole('button', { name: /Skip \(/i });
      expect(btn).toBeEnabled();
      return btn;
    });
    await user.click(skipBtn);
    expect(screen.getByText('Skipped')).toBeInTheDocument();

    // Direct same-crate reload: unmount and remount without switching crates -> Crate A starts fresh
    firstRender.unmount();
    const secondRender = render(<App />);

    await user.click(screen.getByRole('button', { name: /Load your crate/i }));
    fireEvent.drop(screen.getByText(/Drop a .zip archive/), {
      dataTransfer: {
        files: [new File([makeZip('Crate A', 'Track A') as BlobPart], 'a.zip', { type: 'application/zip' })],
      },
    });
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Crate A/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Play 1s audio cue/i })).toBeEnabled();
    });
    expect(screen.queryByText('Skipped')).not.toBeInTheDocument();

    // Use the in-game Load crate button beside Filters & mode to load Crate B (replaces Crate A, no tabs)
    await user.click(screen.getByRole('button', { name: /^Load crate$/i }));
    fireEvent.drop(screen.getByText(/Drop a .zip archive/), {
      dataTransfer: {
        files: [new File([makeZip('Crate B', 'Track B') as BlobPart], 'b.zip', { type: 'application/zip' })],
      },
    });
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Crate B/i })).toBeInTheDocument();
    });
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByText(/Crate A/i)).not.toBeInTheDocument();
    secondRender.unmount();
  });

  it('cancels a pending demo when opening Load your crate and keeps the existing crate if the modal is closed', async () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const personalZip = zipSync(
      {
        'crate.json': enc(
          JSON.stringify({
            name: 'Personal Crate',
            tracks: [{ file: 'p.mp3', title: 'Personal Track', artist: 'Artist' }],
          }),
        ),
        'p.mp3': new Uint8Array([1, 2, 3, 4]),
      },
      { level: 0 },
    );

    const demoZip = readFileSync(resolve(process.cwd(), 'public/demo-crate.zip'));
    const demoBuf = demoZip.buffer.slice(
      demoZip.byteOffset,
      demoZip.byteOffset + demoZip.byteLength,
    );

    let resolveDemoFetch!: () => void;
    let demoAborted = false;
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        demoAborted = true;
      });
      return new Promise((resolveFetch) => {
        resolveDemoFetch = () => {
          resolveFetch({
            ok: true,
            status: 200,
            blob: async () => new Blob([demoBuf.slice(0)], { type: 'application/zip' }),
          });
        };
      });
    });

    const user = userEvent.setup();
    render(<App />);

    // Load personal crate first
    await user.click(screen.getByRole('button', { name: /Load your crate/i }));
    fireEvent.drop(screen.getByText(/Drop a .zip archive/), {
      dataTransfer: {
        files: [new File([personalZip as BlobPart], 'personal.zip', { type: 'application/zip' })],
      },
    });
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Personal Crate/i })).toBeInTheDocument();
    });

    // Go Home, start a delayed demo, then open and cancel Load your crate
    await user.click(screen.getByRole('button', { name: /^CueCrate$/i }));
    await user.click(screen.getByRole('button', { name: /Try demo crate/i }));
    await user.click(screen.getByRole('button', { name: /Load your crate/i }));
    expect(demoAborted).toBe(true);

    // Even if the stale demo promise resolves behind the modal, cancelling keeps Personal Crate
    await act(async () => {
      resolveDemoFetch();
      await Promise.resolve();
    });
    await user.click(screen.getByRole('button', { name: /Close load crate dialog/i }));
    expect(
      screen.getByRole('button', { name: /Resume Personal Crate/i }),
    ).toBeInTheDocument();
  });

  it('defaults to system color scheme (ignoring stale localStorage), handles live updates/fallbacks/errors, and cleans up theme-switching', async () => {
    const originalMatchMedia = window.matchMedia;
    window.localStorage.setItem('cuecrate:v1:theme', 'dark');

    let listener: ((event: MediaQueryListEvent) => void) | null = null;
    const removeEventListener = vi.fn();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn((_ev: string, fn: (event: MediaQueryListEvent) => void) => {
          listener = fn;
        }),
        removeEventListener,
      })),
    });

    const rafCallbacks = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb) => {
        const id = nextRafId++;
        rafCallbacks.set(id, cb);
        return id;
      });
    const cancelRafSpy = vi
      .spyOn(window, 'cancelAnimationFrame')
      .mockImplementation((id) => {
        rafCallbacks.delete(id);
      });
    const drainRaf = () => {
      act(() => {
        const pending = Array.from(rafCallbacks.values());
        rafCallbacks.clear();
        for (const cb of pending) cb(0);
      });
    };

    try {
      const user = userEvent.setup();
      // Ignores stale localStorage 'dark' and defaults to light when system is not dark
      const first = render(<App />);
      expect(document.documentElement.dataset.theme).toBe('light');

      // Live OS dark-mode switch updates theme and toggles/cleans up theme-switching class
      act(() => {
        listener?.({ matches: true } as MediaQueryListEvent);
      });
      expect(document.documentElement.dataset.theme).toBe('dark');
      expect(document.documentElement.classList.contains('theme-switching')).toBe(true);
      drainRaf();
      expect(document.documentElement.classList.contains('theme-switching')).toBe(false);

      // Manual toggle overrides live system changes for this session only
      await user.click(screen.getByRole('button', { name: /Switch to light mode/i }));
      expect(document.documentElement.dataset.theme).toBe('light');
      drainRaf();
      expect(document.documentElement.classList.contains('theme-switching')).toBe(false);
      act(() => {
        listener?.({ matches: true } as MediaQueryListEvent);
      });
      expect(document.documentElement.dataset.theme).toBe('light');

      first.unmount();
      expect(removeEventListener).toHaveBeenCalledTimes(1);

      // Legacy addListener/removeListener fallback
      let legacyListener: ((event: MediaQueryListEvent) => void) | null = null;
      const removeListener = vi.fn();
      (window.matchMedia as ReturnType<typeof vi.fn>).mockImplementation((query: string) => ({
        matches: true,
        media: query,
        addListener: vi.fn((fn: (event: MediaQueryListEvent) => void) => {
          legacyListener = fn;
        }),
        removeListener,
      }));
      const legacy = render(<App />);
      expect(document.documentElement.dataset.theme).toBe('dark');
      act(() => {
        legacyListener?.({ matches: false } as MediaQueryListEvent);
      });
      expect(document.documentElement.dataset.theme).toBe('light');
      drainRaf();
      expect(document.documentElement.classList.contains('theme-switching')).toBe(false);
      legacy.unmount();
      expect(removeListener).toHaveBeenCalledTimes(1);

      // Throwing matchMedia does not crash the app and falls back to light
      (window.matchMedia as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw new Error('matchMedia unavailable');
      });
      const safe = render(<App />);
      expect(document.documentElement.dataset.theme).toBe('light');
      expect(
        screen.getByRole('heading', {
          name: /Guess your own music library, one cue at a time/i,
        }),
      ).toBeInTheDocument();
      safe.unmount();
    } finally {
      drainRaf();
      rafSpy.mockRestore();
      cancelRafSpy.mockRestore();
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });

  it('cancels a pending demo on browser Back navigation and surfaces demoError in the empty play view', async () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const personalZip = zipSync(
      {
        'crate.json': enc(
          JSON.stringify({
            name: 'Back Nav Crate',
            tracks: [{ file: 'p.mp3', title: 'Keep Me', artist: 'Artist' }],
          }),
        ),
        'p.mp3': new Uint8Array([1, 2, 3, 4]),
      },
      { level: 0 },
    );
    const demoZip = readFileSync(resolve(process.cwd(), 'public/demo-crate.zip'));
    const demoBuf = demoZip.buffer.slice(
      demoZip.byteOffset,
      demoZip.byteOffset + demoZip.byteLength,
    );

    let resolveDemoFetch!: () => void;
    let demoAborted = false;
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        demoAborted = true;
      });
      return new Promise((resolveFetch) => {
        resolveDemoFetch = () => {
          resolveFetch({
            ok: true,
            status: 200,
            blob: async () => new Blob([demoBuf.slice(0)], { type: 'application/zip' }),
          });
        };
      });
    });

    const user = userEvent.setup();
    const first = render(<App />);

    await user.click(screen.getByRole('button', { name: /Load your crate/i }));
    fireEvent.drop(screen.getByText(/Drop a .zip archive/), {
      dataTransfer: {
        files: [new File([personalZip as BlobPart], 'back.zip', { type: 'application/zip' })],
      },
    });
    const skipBtn = await waitFor(() => {
      const btn = screen.getByRole('button', { name: /Skip \(/i });
      expect(btn).toBeEnabled();
      return btn;
    });
    await user.click(skipBtn);
    expect(screen.getByText('Skipped')).toBeInTheDocument();

    // Return Home, kick off slow demo, then navigate Back to #/play via hashchange
    await user.click(screen.getByRole('button', { name: /^CueCrate$/i }));
    await user.click(screen.getByRole('button', { name: /Try demo crate/i }));
    act(() => {
      window.location.hash = '#/play';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(demoAborted).toBe(true);

    await act(async () => {
      resolveDemoFetch();
      await Promise.resolve();
    });
    expect(screen.getByRole('heading', { name: /Back Nav Crate/i })).toBeInTheDocument();
    expect(screen.getByText('Skipped')).toBeInTheDocument();
    first.unmount();

    // Empty play view via stale history #/play cancels pending demo when returning Home and surfaces errors
    let resolveEmptyViewDemo!: () => void;
    let emptyViewDemoAborted = false;
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        emptyViewDemoAborted = true;
      });
      return new Promise((resolveFetch) => {
        resolveEmptyViewDemo = () => {
          resolveFetch({
            ok: true,
            status: 200,
            blob: async () => new Blob([demoBuf.slice(0)], { type: 'application/zip' }),
          });
        };
      });
    });

    const second = render(<App />);
    act(() => {
      window.location.hash = '#/play';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.getByRole('heading', { name: /No crates open/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Try demo crate/i }));
    await user.click(screen.getByRole('button', { name: /^CueCrate$/i }));
    expect(emptyViewDemoAborted).toBe(true);
    await act(async () => {
      resolveEmptyViewDemo();
      await Promise.resolve();
    });
    expect(
      screen.getByRole('heading', {
        name: /Guess your own music library, one cue at a time/i,
      }),
    ).toBeInTheDocument();
    second.unmount();

    // Empty play view surfaces demo fetch errors inline
    fetchMock.mockResolvedValue({ ok: false, status: 503 });
    render(<App />);
    act(() => {
      window.location.hash = '#/play';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.getByRole('heading', { name: /No crates open/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Try demo crate/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/503|demo/i);
    });
  });

  it('tracks session streak across win/loss and resets streak and filter/mode preferences on crate replacement', async () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const makeCrate = (name: string, trackTitle: string, tag: string) =>
      zipSync(
        {
          'crate.json': enc(
            JSON.stringify({
              name,
              tracks: [
                { file: 'only.mp3', title: trackTitle, artist: 'Solo Artist', tags: [tag] },
              ],
            }),
          ),
          'only.mp3': new Uint8Array([1, 2, 3, 4]),
        },
        { level: 0 },
      );

    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: /Load your crate/i }));
    fireEvent.drop(screen.getByText(/Drop a .zip archive/), {
      dataTransfer: {
        files: [new File([makeCrate('Streak Crate', 'Only Song', 'synth') as BlobPart], 's.zip', { type: 'application/zip' })],
      },
    });

    await waitFor(() => {
      expect(screen.getByRole('combobox')).toBeEnabled();
    });
    expect(screen.getByText('Streak 0')).toBeInTheDocument();

    // Collapsed Filters button omits aria-controls until expanded
    const filtersBtn = screen.getByRole('button', { name: /Filters & mode/i });
    expect(filtersBtn).not.toHaveAttribute('aria-controls');

    // Change cue mode + tag filter, then win a round -> Streak increments to 1
    await user.click(filtersBtn);
    expect(filtersBtn).toHaveAttribute('aria-controls', 'crate-filter-drawer');
    await user.click(screen.getByRole('radio', { name: 'Random clip' }));
    await user.click(screen.getByRole('button', { name: /^synth\s+1$/i }));

    const freshCombo = await waitFor(() => {
      const input = screen.getByRole('combobox');
      expect(input).toBeEnabled();
      return input;
    });
    await user.click(freshCombo);
    await user.type(freshCombo, 'Only Song');
    await user.click(screen.getByRole('button', { name: /Guess track/i }));
    await waitFor(() => {
      expect(screen.getByText('Streak 1')).toBeInTheDocument();
    });

    // Next track, give up -> Streak resets to 0
    await user.click(screen.getByRole('button', { name: /Next track/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Skip \(/i })).toBeEnabled();
    });
    for (let i = 0; i < 5; i++) {
      await user.click(screen.getByRole('button', { name: /Skip \(/i }));
    }
    await user.click(screen.getByRole('button', { name: /Give up/i }));
    await waitFor(() => {
      expect(screen.getByText('Streak 0')).toBeInTheDocument();
    });

    // Win again to reach Streak 1, then replace crate -> Streak & preferences reset cleanly
    await user.click(screen.getByRole('button', { name: /Next track/i }));
    const combo2 = await waitFor(() => {
      const input = screen.getByRole('combobox');
      expect(input).toBeEnabled();
      return input;
    });
    await user.click(combo2);
    await user.type(combo2, 'Only Song');
    await user.click(screen.getByRole('button', { name: /Guess track/i }));
    await waitFor(() => {
      expect(screen.getByText('Streak 1')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /^Load crate$/i }));
    fireEvent.drop(screen.getByText(/Drop a .zip archive/), {
      dataTransfer: {
        files: [new File([makeCrate('Fresh Crate', 'New Track', 'rock') as BlobPart], 'f.zip', { type: 'application/zip' })],
      },
    });
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Fresh Crate/i })).toBeInTheDocument();
    });
    expect(screen.getByText('Streak 0')).toBeInTheDocument();
    const freshFiltersBtn = screen.getByRole('button', { name: /Filters & mode/i });
    expect(freshFiltersBtn).toHaveAttribute('aria-expanded', 'false');
    expect(freshFiltersBtn).not.toHaveAttribute('aria-controls');
    await user.click(freshFiltersBtn);
    expect(screen.getByRole('radio', { name: 'Intro' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText(/1 of 1 tracks/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reset tags/i })).not.toBeInTheDocument();
  });
});
