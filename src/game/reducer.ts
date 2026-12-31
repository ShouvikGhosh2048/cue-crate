import {
  MAX_GUESSES,
  type CrateStats,
  type CueMode,
  type GuessEntry,
  type RoundState,
  type StepDurations,
  type TagFilterGroups,
  type TrackItem,
} from '../types/crate';
import { normalizeArtist } from '../lib/search';

export function createRound(params: {
  crateId: string;
  revisionId: string;
  trackMapHash?: string;
  trackId: string;
  cueMode: CueMode;
  stepDurations: StepDurations;
  activeTagGroups: TagFilterGroups;
}): RoundState {
  return {
    crateId: params.crateId,
    revisionId: params.revisionId,
    ...(params.trackMapHash ? { trackMapHash: params.trackMapHash } : {}),
    trackId: params.trackId,
    cueMode: params.cueMode,
    cueOffset: null,
    cueWarning: null,
    effectiveSteps: params.stepDurations,
    stageIndex: 0,
    guesses: [],
    status: 'playing',
    statsRecorded: false,
    activeTagGroups: params.activeTagGroups.map((g) => [...g]),
  };
}

export function applyDecodedCue(
  round: RoundState,
  cue: {
    cueOffset: number;
    cueWarning: string | null;
    effectiveSteps: StepDurations;
  },
): RoundState {
  return {
    ...round,
    // Store the validated offset returned by resolveCueForTrack (which preserves valid frozen offsets)
    cueOffset: cue.cueOffset,
    cueWarning: cue.cueWarning,
    effectiveSteps: cue.effectiveSteps,
  };
}

export function submitTrackGuess(
  round: RoundState,
  candidate: TrackItem,
  target: TrackItem,
): RoundState {
  if (round.status !== 'playing') return round;

  // Prevent duplicate guesses by stable unique track ID
  const alreadyGuessed = round.guesses.some(
    (entry) => entry.kind === 'guess' && entry.trackId === candidate.id,
  );
  if (alreadyGuessed) return round;

  const isExact = candidate.id === target.id;
  const isSameArtist =
    !isExact && normalizeArtist(candidate.artist) === normalizeArtist(target.artist);

  const outcome: 'exact' | 'artist' | 'miss' = isExact
    ? 'exact'
    : isSameArtist
      ? 'artist'
      : 'miss';

  const entry: GuessEntry = {
    kind: 'guess',
    stageIndex: round.stageIndex,
    trackId: candidate.id,
    title: candidate.title,
    artist: candidate.artist,
    album: candidate.album,
    outcome,
  };

  const nextGuesses = [...round.guesses, entry];

  if (isExact) {
    return {
      ...round,
      guesses: nextGuesses,
      status: 'won',
    };
  }

  if (nextGuesses.length >= MAX_GUESSES) {
    return {
      ...round,
      guesses: nextGuesses,
      stageIndex: MAX_GUESSES - 1,
      status: 'lost',
    };
  }

  return {
    ...round,
    guesses: nextGuesses,
    stageIndex: Math.min(MAX_GUESSES - 1, round.stageIndex + 1),
  };
}

export function submitSkip(round: RoundState): RoundState {
  if (round.status !== 'playing') return round;

  const entry: GuessEntry = {
    kind: 'skip',
    stageIndex: round.stageIndex,
  };
  const nextGuesses = [...round.guesses, entry];

  if (nextGuesses.length >= MAX_GUESSES) {
    return {
      ...round,
      guesses: nextGuesses,
      stageIndex: MAX_GUESSES - 1,
      status: 'lost',
    };
  }

  return {
    ...round,
    guesses: nextGuesses,
    stageIndex: Math.min(MAX_GUESSES - 1, round.stageIndex + 1),
  };
}

export function markStatsRecorded(round: RoundState): RoundState {
  if (round.statsRecorded) return round;
  return {
    ...round,
    statsRecorded: true,
  };
}

export function getUnlockedDuration(round: RoundState): number {
  const index = Math.max(0, Math.min(MAX_GUESSES - 1, round.stageIndex));
  return round.effectiveSteps[index]!;
}

export function getNextSkipIncrement(round: RoundState): number | null {
  if (round.stageIndex >= MAX_GUESSES - 1) return null;
  const current = round.effectiveSteps[round.stageIndex]!;
  const next = round.effectiveSteps[round.stageIndex + 1]!;
  return Math.max(0.1, Math.round((next - current) * 10) / 10);
}

export function buildShareText(
  crateName: string,
  round: RoundState,
  stats: CrateStats,
): string {
  const slots: string[] = [];
  for (let i = 0; i < MAX_GUESSES; i++) {
    const entry = round.guesses[i];
    if (!entry) {
      slots.push('⬜');
    } else if (entry.kind === 'skip') {
      slots.push('⬛');
    } else if (entry.outcome === 'exact') {
      slots.push('🟩');
    } else if (entry.outcome === 'artist') {
      slots.push('🟨');
    } else {
      slots.push('🟥');
    }
  }

  const modeLabel =
    round.cueMode === 'random'
      ? 'Random clip'
      : round.cueMode === 'custom'
        ? 'Custom cue'
        : 'Intro';

  const resultLabel =
    round.status === 'won'
      ? `Solved in ${round.guesses.length}/${MAX_GUESSES}`
      : `Missed (${MAX_GUESSES}/${MAX_GUESSES})`;

  return [
    `CueCrate: ${crateName}`,
    `${modeLabel} | ${resultLabel} | Streak ${stats.currentStreak}`,
    `🔊 ${slots.join('')}`,
  ].join('\n');
}
