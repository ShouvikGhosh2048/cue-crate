import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../../App';
import { CueAudioEngine } from '../../audio/engine';
import { LoadCrateModal } from '../LoadCrateModal';
import { DEFAULT_ZIP_LIMITS } from '../../lib/zipParserCore';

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
  beforeEach(() => {
    window.localStorage.clear();
    const demoZip = readFileSync(resolve(process.cwd(), 'public/demo-crate.zip'));
    const demoBuf = demoZip.buffer.slice(
      demoZip.byteOffset,
      demoZip.byteOffset + demoZip.byteLength,
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        arrayBuffer: async () => demoBuf.slice(0),
      })),
    );
    Object.defineProperty(window, 'AudioContext', {
      writable: true,
      value: MockAudioContext,
    });
  });

  it('boots with the demo crate, plays through 6 skips to reveal, and starts next track', async () => {
    const user = userEvent.setup();
    render(<App />);

    // Demo crate loads and renders its title
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: /Classical Masterworks \(Demo\)/i }),
      ).toBeInTheDocument();
    });

    // Wait for active track decoding to finish so Skip/Play become enabled
    const playBtn = await waitFor(() => {
      const btn = screen.getByRole('button', { name: /Play 1s audio cue/i });
      expect(btn).toBeEnabled();
      return btn;
    });

    // Clicking Play invokes Web Audio playback
    await user.click(playBtn);
    expect(
      screen.getByRole('button', { name: /Stop cue playback/i }),
    ).toBeInTheDocument();

    // Open Filters & mode drawer and verify Cue Mode + Tag filter pills render
    await user.click(screen.getByRole('button', { name: /Filters & mode/i }));
    expect(screen.getByRole('radio', { name: 'Random clip' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /classical/i })).toBeInTheDocument();

    // Skip 6 times to trigger immediate round end
    for (let i = 0; i < 5; i++) {
      await user.click(screen.getByRole('button', { name: /Skip \(/i }));
    }
    await user.click(screen.getByRole('button', { name: /Give up/i }));

    // Reveal panel appears with Copy result and Next track
    expect(screen.getByText(/Out of guesses/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Copy result/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Next track/i }));
    await waitFor(() => {
      expect(screen.getByRole('combobox')).toBeInTheDocument();
    });
  });

  it('supports WAI-ARIA combobox search and selection', async () => {
    const user = userEvent.setup();
    render(<App />);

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

    // Either solved or marked Right artist / Miss in guess row 1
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

  it('rejects oversized local files before reading their contents', () => {
    const read = vi.fn();
    render(<LoadCrateModal crates={[]} onClose={vi.fn()} onImported={vi.fn()} onDeleted={vi.fn()} />);
    fireEvent.drop(screen.getByText(/Drop a .zip archive/), {
      dataTransfer: { files: [{ size: DEFAULT_ZIP_LIMITS.maxCompressedBytes + 1, arrayBuffer: read }] },
    });
    expect(screen.getByRole('alert')).toHaveTextContent(/compressed size limit/);
    expect(read).not.toHaveBeenCalled();
  });
});
