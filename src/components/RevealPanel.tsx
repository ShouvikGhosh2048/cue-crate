import { useState } from 'react';
import { Check, Copy, Pause, Play, SkipForward } from 'lucide-react';
import type { CrateStats, RoundState, TrackItem } from '../types/crate';
import type { PlaybackSnapshot } from '../audio/engine';
import { buildShareText } from '../game/reducer';

interface RevealPanelProps {
  crateName: string;
  track: TrackItem;
  round: RoundState;
  stats: CrateStats;
  coverUrl: string | null;
  trackDuration: number;
  playback: PlaybackSnapshot;
  onPlayFull: (startSeconds: number) => void;
  onStopPlayback: () => void;
  onNextTrack: () => void;
}

function formatTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function RevealPanel({
  crateName,
  track,
  round,
  stats,
  coverUrl,
  trackDuration,
  playback,
  onPlayFull,
  onStopPlayback,
  onNextTrack,
}: RevealPanelProps) {
  const [copied, setCopied] = useState(false);

  const isPlayingFull = playback.isPlaying && playback.mode === 'full';
  const currentPos = isPlayingFull ? playback.position : 0;

  const handleCopyShare = async () => {
    const text = buildShareText(crateName, round, stats);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback ignored if clipboard denied
    }
  };

  return (
    <section
      aria-label="Round result"
      className="flex flex-col gap-3 rounded-md border border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-inset)] p-3 wrap-anywhere sm:gap-4 sm:p-4"
    >
      <div className="flex items-start gap-3 sm:gap-4">
        {coverUrl && (
          <img
            src={coverUrl}
            alt={`Cover art for ${track.title}`}
            className="size-16 shrink-0 rounded border border-[var(--sleeve-rule-strong)] object-cover sm:size-24"
          />
        )}
        <div className="min-w-0 flex-1 space-y-1">
          <p
            className="text-sm font-semibold"
            style={{
              color:
                round.status === 'won'
                  ? 'var(--press-jade)'
                  : 'var(--stylus-red)',
            }}
          >
            {round.status === 'won'
              ? `Solved in ${round.guesses.length} ${round.guesses.length === 1 ? 'guess' : 'guesses'}`
              : 'Out of guesses'}
          </p>
          <h2 className="font-display text-xl font-bold leading-tight text-[var(--vinyl-ink)] sm:text-[22px]">
            {track.title}
          </h2>
          <p className="text-sm font-medium text-[var(--vinyl-ink)]">
            {track.artist}
          </p>
          {(track.album || track.year) && (
            <p className="text-xs text-[var(--vinyl-ink-muted)]">
              {[track.album, track.year ? String(track.year) : null]
                .filter(Boolean)
                .join(', ')}
            </p>
          )}
          {track.tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {track.tags.map((tag) => (
                <span
                  key={tag}
                  className="rounded border border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-paper)] px-2 py-0.5 text-xs text-[var(--vinyl-ink-muted)]"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Full-track post-round preview scrubber */}
      {trackDuration > 0 && (
        <div className="flex items-center gap-3 rounded border border-[var(--sleeve-rule)] bg-[var(--sleeve-paper)] px-3 py-2">
          <button
            type="button"
            onClick={() =>
              isPlayingFull ? onStopPlayback() : onPlayFull(currentPos)
            }
            aria-label={isPlayingFull ? 'Stop full track' : 'Play full track'}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--vinyl-ink)] text-[var(--sleeve-paper)] hover:opacity-90"
          >
            {isPlayingFull ? (
              <Pause className="h-4 w-4 fill-current" aria-hidden="true" />
            ) : (
              <Play className="ml-0.5 h-4 w-4 fill-current" aria-hidden="true" />
            )}
          </button>

          <input
            type="range"
            aria-label="Seek revealed track"
            min={0}
            max={Math.max(1, Math.floor(trackDuration))}
            step={0.5}
            value={Math.min(trackDuration, currentPos)}
            onChange={(e) => onPlayFull(Number(e.target.value))}
            className="h-6 min-w-0 flex-1 accent-[var(--obi-cobalt)]"
          />

          <span className="shrink-0 text-xs tabular-nums text-[var(--vinyl-ink-muted)]">
            {formatTime(currentPos)} / {formatTime(trackDuration)}
          </span>
        </div>
      )}

      <div className="order-first flex flex-wrap items-center justify-between gap-2 sm:order-last sm:gap-3 sm:pt-1">
        <button
          type="button"
          onClick={handleCopyShare}
          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-paper)] px-2.5 py-2 text-sm font-medium text-[var(--vinyl-ink)] hover:border-[var(--vinyl-ink)] sm:px-3.5"
        >
          {copied ? (
            <>
              <Check
                className="h-4 w-4 text-[var(--press-jade)]"
                aria-hidden="true"
              />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-4 w-4" aria-hidden="true" />
              <span>Copy result</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onNextTrack}
          className="inline-flex items-center gap-1.5 rounded-md bg-[var(--obi-cobalt)] px-3 py-2 text-sm font-semibold text-white hover:bg-[var(--obi-cobalt-hover)] sm:px-5"
        >
          <span>Next track</span>
          <SkipForward className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}
