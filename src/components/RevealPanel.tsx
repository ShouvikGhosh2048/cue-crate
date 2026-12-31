import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Check, Copy, Disc3, Pause, Play, SkipForward, X } from 'lucide-react';
import type { CrateStats, RoundState, TrackItem } from '../types/crate';
import type { PlaybackSnapshot } from '../audio/engine';
import { buildShareText } from '../game/reducer';
import { copyTextToClipboard } from '../lib/agentPrompt';

interface RevealPanelProps {
  crateName: string;
  track: TrackItem;
  round: RoundState;
  stats: CrateStats;
  coverUrl: string | null;
  trackDuration: number;
  playback: PlaybackSnapshot;
  shortcutsDisabled?: boolean;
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
  shortcutsDisabled = false,
  onPlayFull,
  onStopPlayback,
  onNextTrack,
}: RevealPanelProps) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [pausedPos, setPausedPos] = useState(0);
  const [dragPos, setDragPos] = useState<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const isPointerDraggingRef = useRef(false);

  useEffect(() => {
    setPausedPos(0);
    setDragPos(null);
  }, [track.id]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const isPlayingFull = playback.isPlaying && playback.mode === 'full';
  useLayoutEffect(() => {
    if (isPlayingFull) return;
    const stoppedAt = playback.stoppedAt;
    if (stoppedAt === null || stoppedAt === undefined) return;
    setPausedPos(stoppedAt >= trackDuration - 0.5 ? 0 : stoppedAt);
  }, [isPlayingFull, playback.stoppedAt, trackDuration]);

  const currentPos = dragPos ?? (isPlayingFull ? playback.position : pausedPos);
  const won = round.status === 'won';

  const handleToggleFullPlay = useCallback(() => {
    if (isPlayingFull) {
      setPausedPos(playback.position);
      onStopPlayback();
    } else if (playback.isPlaying) {
      onStopPlayback();
    } else {
      const startAt =
        pausedPos >= Math.max(0, trackDuration - 0.5) ? 0 : pausedPos;
      onPlayFull(startAt);
    }
  }, [
    isPlayingFull,
    playback.isPlaying,
    playback.position,
    pausedPos,
    trackDuration,
    onStopPlayback,
    onPlayFull,
  ]);

  // Spacebar toggles full-track playback while preserving paused position
  useEffect(() => {
    if (shortcutsDisabled || trackDuration <= 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        ((target.tagName === 'INPUT' &&
          (target as HTMLInputElement).type !== 'range') ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'BUTTON' ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      if (!event.repeat) handleToggleFullPlay();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [shortcutsDisabled, trackDuration, handleToggleFullPlay]);

  const progressPct =
    trackDuration > 0
      ? Math.min(100, Math.max(0, (currentPos / trackDuration) * 100))
      : 0;

  const handleCopyShare = async () => {
    const text = buildShareText(crateName, round, stats);
    const ok = await copyTextToClipboard(text);
    if (ok) {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      setCopied(true);
      setCopyError(false);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 2000);
    } else {
      setCopyError(true);
    }
  };

  return (
    <section
      aria-label="Round result"
      className={[
        'flex flex-col gap-3 rounded-md border border-[var(--sleeve-rule-strong)] border-l-[3px] bg-[var(--bay-card-bg)] p-3.5 wrap-anywhere sm:gap-4 sm:p-4',
        won
          ? 'border-l-[var(--press-jade)]'
          : 'border-l-[var(--stylus-red)]',
      ].join(' ')}
    >
      <div className="flex items-start gap-3 sm:gap-4">
        {coverUrl ? (
          <img
            src={coverUrl}
            alt={`Cover art for ${track.title}`}
            className="size-16 shrink-0 rounded border border-[var(--sleeve-rule-strong)] object-cover sm:size-24"
          />
        ) : (
          <div
            aria-hidden="true"
            className="flex size-16 shrink-0 items-center justify-center rounded border border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-paper)] text-[var(--vinyl-ink-muted)] sm:size-24"
          >
            <Disc3 className="h-8 w-8 opacity-65 sm:h-10 sm:w-10" />
          </div>
        )}
        <div className="min-w-0 flex-1 space-y-1">
          <p
            className="inline-flex items-center gap-1.5 text-sm font-semibold"
            style={{
              color: won ? 'var(--press-jade)' : 'var(--stylus-red)',
            }}
          >
            {won ? (
              <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <X className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>
              {won
                ? `Solved in ${round.guesses.length} ${round.guesses.length === 1 ? 'guess' : 'guesses'}`
                : 'Out of guesses'}
            </span>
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
        <div className="flex items-center gap-3 rounded-md border border-[var(--sleeve-rule)] bg-[var(--sleeve-paper)] px-3 py-2">
          <button
            type="button"
            aria-pressed={isPlayingFull}
            onClick={handleToggleFullPlay}
            aria-label={isPlayingFull ? 'Pause full track' : 'Play full track'}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--obi-cobalt)] text-[var(--btn-primary-fg)] shadow-sm transition-all hover:bg-[var(--obi-cobalt-hover)] active:scale-95"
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
            aria-valuetext={`${formatTime(currentPos)} of ${formatTime(trackDuration)}`}
            min={0}
            max={Math.max(1, trackDuration)}
            step={0.5}
            value={Math.min(trackDuration, currentPos)}
            style={
              { '--range-progress': `${progressPct}%` } as CSSProperties
            }
            onPointerDown={() => {
              isPointerDraggingRef.current = true;
            }}
            onChange={(e) => {
              const nextVal = Number(e.target.value);
              setPausedPos(nextVal);
              if (isPointerDraggingRef.current) {
                setDragPos(nextVal);
              } else {
                onPlayFull(nextVal);
              }
            }}
            onPointerUp={(e) => {
              if (!isPointerDraggingRef.current) return;
              isPointerDraggingRef.current = false;
              const nextVal = Number((e.currentTarget as HTMLInputElement).value);
              setDragPos(null);
              setPausedPos(nextVal);
              onPlayFull(nextVal);
            }}
            onPointerCancel={() => {
              isPointerDraggingRef.current = false;
              setDragPos(null);
            }}
            className="h-6 min-w-0 flex-1 rounded-md accent-[var(--obi-cobalt)]"
          />

          <div className="flex shrink-0 items-center gap-2 text-xs tabular-nums text-[var(--vinyl-ink-muted)]">
            <span>
              {formatTime(currentPos)} / {formatTime(trackDuration)}
            </span>
            <kbd
              aria-hidden="true"
              className="hidden rounded border border-[var(--sleeve-rule)] bg-[var(--sleeve-inset)] px-1.5 py-0.5 text-[10px] font-medium sm:inline"
            >
              Space
            </kbd>
          </div>
        </div>
      )}

      {copyError && (
        <p role="status" className="text-xs font-medium text-[var(--artist-ochre)]">
          Could not copy. Clipboard blocked.
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2.5 pt-0.5 sm:gap-3">
        <button
          type="button"
          onClick={() => void handleCopyShare()}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-md border border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-paper)] px-3 py-2 text-sm font-medium text-[var(--vinyl-ink)] hover:border-[var(--vinyl-ink)] sm:px-3.5"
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
          className="riso-btn-primary inline-flex min-h-10 items-center gap-1.5 rounded-md px-4 py-2 text-sm font-bold transition-all sm:px-5"
        >
          <span>Next track</span>
          <SkipForward className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}
