import { describe, expect, it } from 'vitest';
import {
  computeEffectiveSteps,
  extractWaveformPeaks,
  resolveCueForTrack,
  type ChannelAudioData,
} from '../analysis';
import { DEFAULT_STEP_DURATIONS } from '../../types/crate';

function makeAudioBuffer(
  durationSeconds: number,
  sampleRate = 1000,
  fill?: (t: number) => number,
): ChannelAudioData {
  const length = Math.floor(durationSeconds * sampleRate);
  const data = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    data[i] = fill ? fill(t) : Math.sin(2 * Math.PI * 220 * t) * 0.5;
  }
  return {
    duration: durationSeconds,
    sampleRate,
    numberOfChannels: 1,
    getChannelData: () => data,
  };
}

describe('audio analysis & cue resolution', () => {
  it('proportionally scales all 6 stages for short tracks under maxStep', () => {
    const scaled = computeEffectiveSteps(DEFAULT_STEP_DURATIONS, 8);
    expect(scaled).toHaveLength(6);
    expect(scaled[5]).toBe(8);
    expect(scaled[0]).toBe(0.5);
    for (let i = 1; i < 6; i++) {
      expect(scaled[i]!).toBeGreaterThan(scaled[i - 1]!);
    }
  });

  it('warns and falls back to 0:00 on invalid custom cueStart', () => {
    const audio = makeAudioBuffer(25);
    const resolved = resolveCueForTrack({
      audio,
      cueMode: 'custom',
      baseSteps: DEFAULT_STEP_DURATIONS,
      customCueStart: 40,
    });
    expect(resolved.cueOffset).toBe(0);
    expect(resolved.cueWarning).toMatch(/outside this track/i);
  });

  it('avoids silent regions in random clip mode and freezes offset when provided', () => {
    // Silent from 0..45s, loud from 45..80s
    const audio = makeAudioBuffer(80, 1000, (t) => (t >= 45 ? 0.6 : 0));
    let call = 0;
    const deterministicRng = () => {
      const seq = [0.05, 0.15, 0.25, 0.8];
      return seq[call++ % seq.length]!;
    };

    const resolved = resolveCueForTrack({
      audio,
      cueMode: 'random',
      baseSteps: DEFAULT_STEP_DURATIONS,
      rng: deterministicRng,
    });
    expect(resolved.cueOffset).toBeGreaterThanOrEqual(45);

    // Freezing preserves exact offset on reload
    const reloaded = resolveCueForTrack({
      audio,
      cueMode: 'random',
      baseSteps: DEFAULT_STEP_DURATIONS,
      frozenCueOffset: resolved.cueOffset,
      rng: () => 0.01,
    });
    expect(reloaded.cueOffset).toBe(resolved.cueOffset);
  });

  it('handles random clip mode gracefully when track is shorter than maxStep', () => {
    const shortAudio = makeAudioBuffer(10);
    const resolved = resolveCueForTrack({
      audio: shortAudio,
      cueMode: 'random',
      baseSteps: DEFAULT_STEP_DURATIONS,
    });
    expect(resolved.cueOffset).toBe(0);
    expect(resolved.effectiveSteps[5]).toBe(10);

    // Very short recording (150ms): frozen 200ms offset must reset to 0 instead of staying silent
    const tinyAudio = makeAudioBuffer(0.15);
    const tinyResolved = resolveCueForTrack({
      audio: tinyAudio,
      cueMode: 'intro',
      baseSteps: DEFAULT_STEP_DURATIONS,
      frozenCueOffset: 0.2,
    });
    expect(tinyResolved.cueOffset).toBe(0);
  });

  it('extracts normalized waveform peaks of the requested bar count', () => {
    const audio = makeAudioBuffer(20);
    const peaks = extractWaveformPeaks(audio, 0, 16, 64);
    expect(peaks).toHaveLength(64);
    for (const p of peaks) {
      expect(p).toBeGreaterThanOrEqual(0.1);
      expect(p).toBeLessThanOrEqual(1);
    }
  });
});
