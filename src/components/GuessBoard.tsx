import { Check, Disc3, FastForward, X } from 'lucide-react';
import { MAX_GUESSES, type GuessEntry } from '../types/crate';

interface GuessBoardProps {
  guesses: GuessEntry[];
  activeStageIndex: number;
  isPlayingRound: boolean;
}

export function GuessBoard({
  guesses,
  activeStageIndex,
  isPlayingRound,
}: GuessBoardProps) {
  const rows = Array.from({ length: MAX_GUESSES }, (_, i) => i);

  return (
    <ol aria-label="Guess history" className="space-y-1">
      {rows.map((rowIndex) => {
        const entry = guesses[rowIndex];
        const isCurrent = isPlayingRound && rowIndex === activeStageIndex && !entry;

        return (
          <li
            key={rowIndex}
            className={[
              'flex min-h-8 items-center gap-2 rounded-md border px-2 py-1 text-sm transition-colors sm:min-h-9 sm:gap-3 sm:px-3 sm:py-1.5',
              isCurrent
                ? 'border-[var(--obi-cobalt)] bg-[var(--sleeve-paper)]'
                : entry
                  ? 'border-[var(--sleeve-rule)] bg-[var(--sleeve-inset)]'
                  : 'border-[var(--sleeve-rule)] bg-[var(--sleeve-paper)]',
            ].join(' ')}
          >
            <span
              className={[
                'w-4 shrink-0 text-xs font-semibold tabular-nums',
                isCurrent
                  ? 'text-[var(--obi-cobalt)]'
                  : 'text-[var(--vinyl-ink-muted)]',
              ].join(' ')}
            >
              {rowIndex + 1}
            </span>

            {!entry ? (
              <span className="text-xs text-[var(--vinyl-ink-muted)]">
                {isCurrent ? 'Current attempt' : ''}
              </span>
            ) : entry.kind === 'skip' ? (
              <div className="flex min-w-0 flex-1 items-center gap-2 text-[var(--vinyl-ink-muted)]">
                <FastForward className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Skipped</span>
              </div>
            ) : entry.outcome === 'exact' ? (
              <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <Check
                    className="h-4 w-4 shrink-0 text-[var(--press-jade)]"
                    aria-hidden="true"
                  />
                  <span className="truncate font-semibold text-[var(--vinyl-ink)]">
                    {entry.title}
                  </span>
                  <span className="truncate text-[var(--vinyl-ink-muted)]">
                    {entry.artist}
                  </span>
                </div>
                <span className="shrink-0 text-xs font-semibold text-[var(--press-jade)]">
                  Correct
                </span>
              </div>
            ) : entry.outcome === 'artist' ? (
              <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <Disc3
                    className="h-4 w-4 shrink-0 text-[var(--artist-ochre)]"
                    aria-hidden="true"
                  />
                  <span className="truncate font-medium text-[var(--vinyl-ink)]">
                    {entry.title}
                  </span>
                  <span className="truncate text-[var(--vinyl-ink-muted)]">
                    {entry.artist}
                  </span>
                </div>
                <span className="shrink-0 text-xs font-semibold text-[var(--artist-ochre)]">
                  Right artist
                </span>
              </div>
            ) : (
              <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <X
                    className="h-4 w-4 shrink-0 text-[var(--stylus-red)]"
                    aria-hidden="true"
                  />
                  <span className="truncate font-medium text-[var(--vinyl-ink)]">
                    {entry.title}
                  </span>
                  <span className="truncate text-[var(--vinyl-ink-muted)]">
                    {entry.artist}
                  </span>
                </div>
                <span className="shrink-0 text-xs font-medium text-[var(--stylus-red)]">
                  Miss
                </span>
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
