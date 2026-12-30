import { Pause, Play, Loader2 } from 'lucide-react';
import type { CueMode, StepDurations } from '../types/crate';
import type { PlaybackSnapshot } from '../audio/engine';

interface CueStripProps {
  effectiveSteps: StepDurations;
  stageIndex: number;
  waveformPeaks: number[];
  playback: PlaybackSnapshot;
  isDecoding: boolean;
  disabled: boolean;
  cueMode: CueMode;
  clipRegion: { startFraction: number; endFraction: number } | null;
  isRevealed: boolean;
  trackDuration: number | null;
  cueOffset: number | null;
  onTogglePlay: () => void;
}

function formatSeconds(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = Math.floor(safe % 60);
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

function formatStepLabel(sec: number): string {
  return Number.isInteger(sec) ? `${sec}s` : `${sec.toFixed(1)}s`;
}

export function CueStrip({
  effectiveSteps,
  stageIndex,
  waveformPeaks,
  playback,
  isDecoding,
  disabled,
  cueMode,
  clipRegion,
  isRevealed,
  trackDuration,
  cueOffset,
  onTogglePlay,
}: CueStripProps) {
  const maxStep = Math.max(0.1, effectiveSteps[5]);
  const unlockedDuration = effectiveSteps[Math.max(0, Math.min(5, stageIndex))]!;
  const unlockedPercent = Math.min(100, (unlockedDuration / maxStep) * 100);

  const isPlayingSnippet = playback.isPlaying && playback.mode === 'snippet';
  const playheadPercent = isPlayingSnippet
    ? Math.min(unlockedPercent, (playback.position / maxStep) * 100)
    : 0;

  const peaks =
    waveformPeaks.length > 0 ? waveformPeaks : new Array<number>(96).fill(0.28);

  return (
    <section aria-label="Audio cue player" className="space-y-3">
      <div className="flex items-stretch gap-3 sm:gap-4">
        {/* Primary circular tactile play actuator */}
        <button
          type="button"
          onClick={onTogglePlay}
          disabled={disabled || isDecoding}
          aria-pressed={isPlayingSnippet}
          aria-label={
            isDecoding
              ? 'Loading audio cue'
              : isPlayingSnippet
                ? 'Stop cue playback'
                : `Play ${formatStepLabel(unlockedDuration)} audio cue`
          }
          className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[var(--obi-cobalt)] text-white shadow-sm transition-colors hover:bg-[var(--obi-cobalt-hover)] disabled:cursor-not-allowed disabled:opacity-45 sm:h-16 sm:w-16"
        >
          {isDecoding ? (
            <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
          ) : isPlayingSnippet ? (
            <Pause className="h-6 w-6 fill-current" aria-hidden="true" />
          ) : (
            <Play className="ml-0.5 h-6 w-6 fill-current" aria-hidden="true" />
          )}
        </button>

        {/* Proportional 6-stage Cue Strip */}
        <div className="min-w-0 flex-1">
          <div
            className="relative h-14 w-full overflow-hidden rounded-md border border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-inset)] sm:h-16"
            role="img"
            aria-label={`Unlocked cue window is ${formatStepLabel(unlockedDuration)} out of ${formatStepLabel(maxStep)}`}
          >
            {/* Locked region masked with hatching — never leaks future waveform peaks */}
            <div
              className="cue-locked-hatch absolute inset-y-0 right-0"
              style={{ left: `${unlockedPercent}%` }}
            />

            {/* Unlocked region background */}
            <div
              className="absolute inset-y-0 left-0 bg-[var(--sleeve-paper)]"
              style={{ width: `${unlockedPercent}%` }}
            />

            {/* Active playback progress wash */}
            {isPlayingSnippet && (
              <div
                className="pointer-events-none absolute inset-y-0 left-0 bg-[rgba(30,74,217,0.14)]"
                style={{ width: `${playheadPercent}%` }}
              />
            )}

            {/* Real decoded waveform peaks — strictly clipped to unlocked cue window */}
            <div
              className="pointer-events-none absolute inset-0 overflow-hidden"
              style={{
                clipPath: `inset(0 ${Math.max(0, 100 - unlockedPercent)}% 0 0)`,
              }}
            >
              <div className="flex h-full w-full items-center gap-[1.5px] px-1">
                {peaks.map((peak, index) => {
                  const barPercent = ((index + 0.5) / peaks.length) * 100;
                  const isPlayed = isPlayingSnippet && barPercent <= playheadPercent;
                  const heightPct = Math.max(12, Math.round(peak * 78));
                  return (
                    <span
                      key={index}
                      className="flex-1 rounded-[1px]"
                      style={{
                        height: `${heightPct}%`,
                        backgroundColor: isPlayed
                          ? 'var(--obi-cobalt)'
                          : 'rgba(23, 28, 25, 0.72)',
                      }}
                    />
                  );
                })}
              </div>
            </div>

            {/* Six-stage divider rules */}
            {effectiveSteps.slice(0, 5).map((step, i) => {
              const leftPct = (step / maxStep) * 100;
              const isBoundary = i === stageIndex;
              return (
                <div
                  key={i}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0"
                  style={{
                    left: `${leftPct}%`,
                    width: isBoundary ? '2px' : '1px',
                    backgroundColor: isBoundary
                      ? 'var(--obi-cobalt)'
                      : 'rgba(23, 28, 25, 0.24)',
                  }}
                />
              );
            })}

            {/* Moving playhead needle */}
            {isPlayingSnippet && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 w-[2px] bg-[var(--stylus-red)]"
                style={{ left: `${playheadPercent}%` }}
              />
            )}
          </div>

          {/* Timing strip beneath waveform */}
          <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-[var(--vinyl-ink-muted)] tabular-nums">
            <div className="flex items-center gap-2">
              <span className="font-medium text-[var(--vinyl-ink)]">
                {isPlayingSnippet
                  ? `${playback.position.toFixed(1)}s`
                  : '0.0s'}
              </span>
              <span>of {formatStepLabel(unlockedDuration)} unlocked</span>
            </div>
            <div className="flex items-center gap-2">
              <span>Max {formatStepLabel(maxStep)}</span>
              <span className="hidden text-[var(--vinyl-ink-muted)] sm:inline">
                {isPlayingSnippet ? 'Space to stop' : 'Space to play'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Quiet secondary clip-position indicator for Random Clip / Custom Cue modes */}
      {clipRegion && (cueMode !== 'intro' || isRevealed) && (
        <div className="flex items-center gap-3 pt-0.5 text-xs text-[var(--vinyl-ink-muted)]">
          <span className="shrink-0">
            {cueMode === 'random'
              ? 'Random clip window'
              : cueMode === 'custom'
                ? 'Custom cue point'
                : 'Intro window'}
          </span>
          <div
            className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--sleeve-inset)]"
            aria-hidden="true"
          >
            <div
              className="absolute inset-y-0 rounded-full bg-[var(--vinyl-ink-muted)]"
              style={{
                left: `${clipRegion.startFraction * 100}%`,
                width: `${Math.max(3, (clipRegion.endFraction - clipRegion.startFraction) * 100)}%`,
              }}
            />
          </div>
          {isRevealed && trackDuration !== null && cueOffset !== null ? (
            <span className="shrink-0 tabular-nums">
              {formatSeconds(cueOffset)}–{formatSeconds(Math.min(trackDuration, cueOffset + maxStep))}{' '}
              ({formatSeconds(trackDuration)})
            </span>
          ) : (
            <span className="shrink-0">{cueOffset === 0 ? 'Start' : 'Mid-track'}</span>
          )}
        </div>
      )}
    </section>
  );
}
