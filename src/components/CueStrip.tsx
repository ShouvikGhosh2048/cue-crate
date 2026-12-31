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
  wonRound?: boolean;
  trackDuration: number | null;
  cueOffset: number | null;
  onTogglePlay: () => void;
}

const DECODING_PLACEHOLDER_PEAKS = Array.from({ length: 72 }, (_, i) =>
  0.22 + Math.abs(Math.sin(i * 0.42)) * 0.34,
);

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
  wonRound = false,
  trackDuration,
  cueOffset,
  onTogglePlay,
}: CueStripProps) {
  const maxStep = Math.max(0.1, effectiveSteps[5]);
  const safeStageIndex = Math.max(0, Math.min(5, stageIndex));
  const unlockedDuration = effectiveSteps[safeStageIndex]!;
  const unlockedPercent = isRevealed
    ? 100
    : Math.min(100, (unlockedDuration / maxStep) * 100);

  const isPlayingSnippet = playback.isPlaying && playback.mode === 'snippet';
  const playheadPercent = isPlayingSnippet
    ? Math.min(unlockedPercent, (playback.position / maxStep) * 100)
    : 0;

  const peaks =
    waveformPeaks.length > 0 ? waveformPeaks : DECODING_PLACEHOLDER_PEAKS;
  const canInteract = !disabled && !isDecoding;

  return (
    <section aria-label="Audio cue player" className="space-y-2.5">
      <div className="flex items-stretch gap-3 sm:gap-4">
        {/* Primary circular tactile play actuator */}
        <button
          type="button"
          onClick={onTogglePlay}
          disabled={!canInteract}
          aria-pressed={isPlayingSnippet}
          aria-label={
            isDecoding
              ? 'Loading audio cue'
              : isPlayingSnippet
                ? 'Stop cue playback'
                : isRevealed
                  ? `Play ${formatStepLabel(maxStep)} revealed cue`
                  : `Play ${formatStepLabel(unlockedDuration)} audio cue`
          }
          className="riso-btn-primary flex h-14 w-14 shrink-0 items-center justify-center rounded-full transition-all disabled:cursor-not-allowed disabled:opacity-45 sm:h-16 sm:w-16"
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
            onClick={() => {
              if (canInteract) onTogglePlay();
            }}
            className={[
              'fluoroscan-window relative h-14 w-full overflow-hidden rounded-[7px] transition-colors sm:h-16',
              canInteract ? 'cursor-pointer hover:border-[var(--obi-cobalt)]' : '',
            ].join(' ')}
            role="img"
            aria-label={
              isDecoding
                ? 'Decoding audio cue'
                : isRevealed
                  ? `Full ${formatStepLabel(maxStep)} cue window revealed`
                  : `Unlocked cue window is ${formatStepLabel(unlockedDuration)} out of ${formatStepLabel(maxStep)}`
            }
          >
            {/* Locked region masked with hatching — never leaks future waveform peaks */}
            {!isRevealed && (
              <div
                className="cue-locked-hatch absolute inset-y-0 right-0"
                style={{ left: `${unlockedPercent}%` }}
              />
            )}

            {/* Unlocked region background */}
            <div
              className="absolute inset-y-0 left-0 bg-[var(--strip-unlocked-bg)]"
              style={{ width: `${unlockedPercent}%` }}
            />

            {/* Active playback progress wash */}
            {isPlayingSnippet && (
              <div
                className="pointer-events-none absolute inset-y-0 left-0 bg-[var(--strip-played-bg)]"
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
              <div
                className={[
                  'flex h-full w-full items-center gap-[1.5px] px-1',
                  isDecoding ? 'opacity-40 animate-pulse' : '',
                ].join(' ')}
              >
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
                          ? 'var(--strip-bar-played)'
                          : 'var(--strip-bar-unlocked)',
                      }}
                    />
                  );
                })}
              </div>
            </div>

            {/* Six-stage divider rules */}
            {effectiveSteps.slice(0, 5).map((step, i) => {
              const leftPct = (step / maxStep) * 100;
              const isBoundary = i === safeStageIndex;
              const boundaryColor =
                isRevealed && wonRound ? 'var(--strip-bar-played)' : 'var(--strip-gate-ink)';
              return (
                <div
                  key={i}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0"
                  style={{
                    left: `${leftPct}%`,
                    width: isBoundary ? '2px' : '1px',
                    backgroundColor: isBoundary
                      ? boundaryColor
                      : 'var(--ink-divider)',
                  }}
                />
              );
            })}

            {/* Moving playhead needle */}
            {isPlayingSnippet && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 w-[2px] bg-[var(--strip-playhead)]"
                style={{ left: `${playheadPercent}%` }}
              />
            )}
          </div>

          {/* Timing & 6-stage progression scale beneath waveform */}
          <div className="font-mono-meter mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11.5px] text-[var(--vinyl-ink-muted)]">
            <div className="flex items-center gap-1.5">
              {isDecoding ? (
                <span>Decoding…</span>
              ) : (
                <>
                  <span className="font-medium text-[var(--vinyl-ink)]">
                    {isPlayingSnippet ? `${playback.position.toFixed(1)}s` : '0.0s'}
                  </span>
                  <span>
                    {isRevealed
                      ? `of ${formatStepLabel(maxStep)} revealed`
                      : `of ${formatStepLabel(unlockedDuration)} unlocked`}
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-2.5">
              <div className="flex items-center gap-2" aria-hidden="true">
                {effectiveSteps.map((step, idx) => {
                  const isCurrent = idx === safeStageIndex;
                  const isUnlocked = isRevealed || idx < safeStageIndex;
                  return (
                    <span
                      key={idx}
                      className={
                        isCurrent
                          ? isRevealed
                            ? wonRound
                              ? 'font-semibold text-[var(--press-jade)]'
                              : 'font-semibold text-[var(--stylus-red)]'
                            : 'font-semibold text-[var(--accent-text)]'
                          : isUnlocked
                            ? 'text-[var(--vinyl-ink)]'
                            : 'text-[var(--vinyl-ink-muted)]'
                      }
                    >
                      {formatStepLabel(step)}
                    </span>
                  );
                })}
              </div>
              {!isDecoding && !isRevealed && (
                <span className="hidden text-[var(--vinyl-ink-muted)] sm:inline">
                  {playback.isPlaying ? 'Space to stop' : 'Space to play'}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Quiet secondary clip-position indicator for Random Clip / Custom Cue modes */}
      {clipRegion && (cueMode !== 'intro' || isRevealed) && (() => {
        const widthPct = Math.max(
          3,
          (clipRegion.endFraction - clipRegion.startFraction) * 100,
        );
        const leftPct = Math.min(
          100 - widthPct,
          Math.max(0, clipRegion.startFraction * 100),
        );
        return (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-0.5 text-xs text-[var(--vinyl-ink-muted)]">
            <span className="shrink-0">
              {cueMode === 'random'
                ? 'Random clip'
                : cueMode === 'custom'
                  ? 'Custom cue'
                  : 'Intro'}
            </span>
            <div
              className="relative h-1.5 min-w-[96px] flex-1 overflow-hidden rounded-full bg-[var(--sleeve-inset)]"
              aria-hidden="true"
            >
              <div
                className="absolute inset-y-0 rounded-full bg-[var(--vinyl-ink-muted)]"
                style={{
                  left: `${leftPct}%`,
                  width: `${widthPct}%`,
                }}
              />
            </div>
            {isRevealed && trackDuration !== null && cueOffset !== null ? (
              <span className="shrink-0 tabular-nums">
                {formatSeconds(cueOffset)}–
                {formatSeconds(Math.min(trackDuration, cueOffset + maxStep))} (
                {formatSeconds(trackDuration)})
              </span>
            ) : (
              <span className="shrink-0">{cueOffset === 0 ? 'Start' : 'Mid-track'}</span>
            )}
          </div>
        );
      })()}
    </section>
  );
}
