export type StepDurations = readonly [number, number, number, number, number, number];

export const DEFAULT_STEP_DURATIONS: StepDurations = [1, 2, 4, 7, 11, 16];
export const MAX_GUESSES = 6;

export type CueMode = 'intro' | 'custom' | 'random';

export type TagFilterGroup = string[];
export type TagFilterGroups = TagFilterGroup[];

export interface TrackItem {
  id: string;
  file: string;
  title: string;
  artist: string;
  album?: string;
  year?: number;
  tags: string[];
  aliases: string[];
  cueStart?: number;
  cover?: string;
}

export interface CrateManifest {
  version: number;
  name: string;
  description?: string;
  author?: string;
  cover?: string;
  defaultCueMode: CueMode;
  stepDurations: StepDurations;
  tracks: TrackItem[];
}

export interface CrateStats {
  played: number;
  won: number;
  currentStreak: number;
  bestStreak: number;
  distribution: [number, number, number, number, number, number];
}

export function createEmptyStats(): CrateStats {
  return {
    played: 0,
    won: 0,
    currentStreak: 0,
    bestStreak: 0,
    distribution: [0, 0, 0, 0, 0, 0],
  };
}

export interface CrateSource {
  readBlob(path: string): Promise<Blob | null>;
}

export interface LoadedCrate {
  id: string;
  revisionId: string;
  isBuiltIn?: boolean;
  loadedAt: number;
  sizeBytes: number;
  manifest: CrateManifest;
  stats: CrateStats;
  source: CrateSource;
}

export interface SkippedTrackNotice {
  label: string;
  reason: string;
}

export interface ImportReport {
  importedCount: number;
  skippedTracks: SkippedTrackNotice[];
  warnings: string[];
}

export interface ParsedZipCrate {
  manifest: CrateManifest;
  source: CrateSource;
  totalBytes: number;
  report: ImportReport;
}

export type GuessEntry =
  | {
      kind: 'skip';
      stageIndex: number;
    }
  | {
      kind: 'guess';
      stageIndex: number;
      trackId: string;
      title: string;
      artist: string;
      album?: string;
      outcome: 'exact' | 'artist' | 'miss';
    };

export type RoundStatus = 'playing' | 'won' | 'lost';

export interface RoundState {
  crateId: string;
  revisionId: string;
  trackMapHash?: string;
  trackId: string;
  cueMode: CueMode;
  cueOffset: number | null;
  cueWarning: string | null;
  effectiveSteps: StepDurations;
  stageIndex: number;
  guesses: GuessEntry[];
  status: RoundStatus;
  statsRecorded: boolean;
  activeTagGroups: TagFilterGroups;
}

export interface DecodedTrackMeta {
  trackId: string;
  duration: number;
  cueOffset: number;
  cueWarning: string | null;
  effectiveSteps: StepDurations;
  waveformPeaks: number[];
  clipRegion: {
    startFraction: number;
    endFraction: number;
  };
}
