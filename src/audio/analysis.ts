import type { CueMode, StepDurations } from '../types/crate';

export interface ChannelAudioData {
  duration: number;
  sampleRate: number;
  numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

const MAX_RMS_PROBES = 12;
const SILENCE_RMS_THRESHOLD = 0.025;
const MIN_PLAYABLE_WINDOW = 0.25;

export function computeEffectiveSteps(
  baseSteps: StepDurations,
  availableDuration: number,
): StepDurations {
  const maxStep = baseSteps[5];
  if (!Number.isFinite(availableDuration) || availableDuration <= 0) {
    return baseSteps;
  }
  if (availableDuration >= maxStep) {
    return baseSteps;
  }

  const ratio = availableDuration / maxStep;
  const scaled = baseSteps.map((step) =>
    Math.max(0.05, Math.min(availableDuration, Math.round(step * ratio * 100) / 100)),
  );
  // Guarantee final step equals availableDuration (capped) and stays strictly non-decreasing
  scaled[5] = Math.round(availableDuration * 100) / 100;
  for (let i = 1; i < 6; i++) {
    if (scaled[i]! <= scaled[i - 1]!) {
      scaled[i] = Math.min(
        scaled[5]!,
        Math.round((scaled[i - 1]! + 0.02) * 100) / 100,
      );
    }
  }

  return [
    scaled[0]!,
    scaled[1]!,
    scaled[2]!,
    scaled[3]!,
    scaled[4]!,
    scaled[5]!,
  ];
}

export function computeWindowRms(
  audio: ChannelAudioData,
  startSeconds: number,
  windowSeconds: number,
): number {
  const sr = audio.sampleRate;
  const ch0 = audio.getChannelData(0);
  const startSample = Math.max(0, Math.floor(startSeconds * sr));
  const endSample = Math.min(
    ch0.length,
    Math.floor((startSeconds + windowSeconds) * sr),
  );
  const length = endSample - startSample;
  if (length <= 0) return 0;

  // Stride for fast analysis on long tracks
  const stride = Math.max(1, Math.floor(length / 4096));
  let sumSq = 0;
  let count = 0;
  for (let i = startSample; i < endSample; i += stride) {
    const s = ch0[i] ?? 0;
    sumSq += s * s;
    count += 1;
  }

  return count > 0 ? Math.sqrt(sumSq / count) : 0;
}

function findFirstAudibleOffset(audio: ChannelAudioData, maxSearchSeconds: number): number {
  const limit = Math.min(audio.duration * 0.2, maxSearchSeconds);
  const step = 0.25;
  for (let t = 0; t <= limit; t += step) {
    if (computeWindowRms(audio, t, 0.4) >= SILENCE_RMS_THRESHOLD) {
      return Math.round(t * 100) / 100;
    }
  }
  return 0;
}

export interface ResolvedCueResult {
  cueOffset: number;
  cueWarning: string | null;
  effectiveSteps: StepDurations;
  clipRegion: {
    startFraction: number;
    endFraction: number;
  };
}

export function resolveCueForTrack(params: {
  audio: ChannelAudioData;
  cueMode: CueMode;
  baseSteps: StepDurations;
  customCueStart?: number;
  frozenCueOffset?: number | null;
  rng?: () => number;
}): ResolvedCueResult {
  const { audio, cueMode, baseSteps, customCueStart, frozenCueOffset } = params;
  const rng = params.rng ?? Math.random;
  const duration = Math.max(0, audio.duration);
  const maxStep = baseSteps[5];

  let cueOffset = 0;
  let cueWarning: string | null = null;

  const maxFrozenOffset = Math.max(
    0,
    duration - Math.min(MIN_PLAYABLE_WINDOW, duration * 0.25),
  );

  if (
    frozenCueOffset !== undefined &&
    frozenCueOffset !== null &&
    Number.isFinite(frozenCueOffset) &&
    frozenCueOffset >= 0 &&
    frozenCueOffset < maxFrozenOffset
  ) {
    cueOffset = frozenCueOffset;
  } else if (cueMode === 'intro') {
    cueOffset = 0;
  } else if (cueMode === 'custom') {
    if (customCueStart !== undefined) {
      if (
        !Number.isFinite(customCueStart) ||
        customCueStart < 0 ||
        customCueStart > Math.max(0, duration - MIN_PLAYABLE_WINDOW)
      ) {
        cueWarning = `Custom cue point (${customCueStart}s) is outside this track's ${duration.toFixed(1)}s length. Playing from 0:00 instead.`;
        cueOffset = 0;
      } else {
        cueOffset = customCueStart;
      }
    } else {
      cueOffset = findFirstAudibleOffset(audio, 15);
    }
  } else {
    // Random clip mode
    const marginStart = duration * 0.1;
    const marginEnd = duration - maxStep - duration * 0.05;

    let rangeMin = marginStart;
    let rangeMax = marginEnd;

    if (rangeMax <= rangeMin) {
      // Short track fallback: earlier valid window without margins
      rangeMin = 0;
      rangeMax = Math.max(0, duration - maxStep);
    }

    if (rangeMax <= 0) {
      cueOffset = 0;
    } else {
      let bestOffset = rangeMin;
      let bestRms = -1;
      const probeWindow = Math.min(2.5, maxStep, duration);

      for (let i = 0; i < MAX_RMS_PROBES; i++) {
        const candidate = rangeMin + rng() * (rangeMax - rangeMin);
        const rms = computeWindowRms(audio, candidate, probeWindow);
        if (rms > bestRms) {
          bestRms = rms;
          bestOffset = candidate;
        }
        if (rms >= SILENCE_RMS_THRESHOLD) {
          bestOffset = candidate;
          break;
        }
      }

      cueOffset = Math.round(bestOffset * 100) / 100;
    }
  }

  const available = Math.max(0, duration - cueOffset);
  const effectiveSteps = computeEffectiveSteps(baseSteps, available);
  const effectiveMax = effectiveSteps[5];

  const startFraction = duration > 0 ? Math.max(0, Math.min(1, cueOffset / duration)) : 0;
  const endFraction =
    duration > 0 ? Math.max(startFraction, Math.min(1, (cueOffset + effectiveMax) / duration)) : 1;

  return {
    cueOffset,
    cueWarning,
    effectiveSteps,
    clipRegion: { startFraction, endFraction },
  };
}

export function extractWaveformPeaks(
  audio: ChannelAudioData,
  startSeconds: number,
  windowDurationSeconds: number,
  barCount = 120,
): number[] {
  const count = Math.max(12, barCount);
  const sr = audio.sampleRate;
  const ch0 = audio.getChannelData(0);
  const ch1 = audio.numberOfChannels > 1 ? audio.getChannelData(1) : null;

  const startSample = Math.max(0, Math.floor(startSeconds * sr));
  const endSample = Math.min(
    ch0.length,
    Math.floor((startSeconds + windowDurationSeconds) * sr),
  );
  const totalSamples = Math.max(1, endSample - startSample);
  const samplesPerBar = totalSamples / count;

  const rawPeaks = new Array<number>(count).fill(0);
  let maxPeak = 0;

  for (let b = 0; b < count; b++) {
    const bStart = startSample + Math.floor(b * samplesPerBar);
    const bEnd = Math.min(endSample, startSample + Math.floor((b + 1) * samplesPerBar));
    const span = Math.max(1, bEnd - bStart);
    const stride = Math.max(1, Math.floor(span / 128));

    let peak = 0;
    for (let i = bStart; i < bEnd; i += stride) {
      let amp = Math.abs(ch0[i] ?? 0);
      if (ch1) {
        amp = Math.max(amp, Math.abs(ch1[i] ?? 0));
      }
      if (amp > peak) peak = amp;
    }

    rawPeaks[b] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }

  if (maxPeak <= 0.0001) {
    return new Array<number>(count).fill(0.12);
  }

  return rawPeaks.map((p) => {
    const normalized = p / maxPeak;
    return Math.round((0.1 + normalized * 0.9) * 1000) / 1000;
  });
}
