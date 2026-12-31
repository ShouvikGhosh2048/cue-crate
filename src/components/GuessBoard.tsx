import { Check, Disc3, FastForward, X } from 'lucide-react';
import { MAX_GUESSES, type GuessEntry, type StepDurations } from '../types/crate';

interface GuessBoardProps {
  guesses: GuessEntry[];
  activeStageIndex: number;
  isPlayingRound: boolean;
  effectiveSteps?: StepDurations;
}

function formatStepLabel(sec: number): string {
  return Number.isInteger(sec) ? `${sec}s` : `${sec.toFixed(1)}s`;
}

export function GuessBoard({
  guesses,
  activeStageIndex,
  isPlayingRound,
  effectiveSteps,
}: GuessBoardProps) {
  const rows = Array.from({ length: MAX_GUESSES }, (_, i) => i);

  return (
    <ol aria-label="Guess history" className="space-y-1.5">
      {rows.map((rowIndex) => {
        const entry = guesses[rowIndex];
        const isCurrent = isPlayingRound && rowIndex === activeStageIndex && !entry;
        const stepSec = effectiveSteps?.[rowIndex];

        let rowTone =
          'border-dashed border-[var(--sleeve-rule)] bg-[var(--sleeve-inset)]/60 text-[var(--vinyl-ink-muted)]';
        if (isCurrent) {
          rowTone =
            'border-[var(--border-ink)] border-l-[3px] border-l-[var(--riso-coral-vivid)] bg-[var(--surface-elevated)]';
        } else if (entry) {
          if (entry.kind === 'skip') {
            rowTone =
              'border-[var(--sleeve-rule)] border-l-[3px] border-l-[var(--sleeve-rule-strong)] bg-[var(--sleeve-inset)]';
          } else if (entry.outcome === 'exact') {
            rowTone =
              'border-[var(--sleeve-rule)] border-l-[3px] border-l-[var(--press-jade)] bg-[var(--bay-card-bg)]';
          } else if (entry.outcome === 'artist') {
            rowTone =
              'border-[var(--sleeve-rule)] border-l-[3px] border-l-[var(--artist-ochre)] bg-[var(--ochre-wash)]';
          } else {
            rowTone =
              'border-[var(--sleeve-rule)] border-l-[3px] border-l-[var(--stylus-red)] bg-[var(--sleeve-paper)]';
          }
        }

        return (
          <li
            key={rowIndex}
            className={[
              'flex min-h-9 items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm transition-colors sm:gap-3 sm:px-3',
              rowTone,
            ].join(' ')}
          >
            <span
              className={[
                'w-4 shrink-0 text-xs font-semibold tabular-nums',
                isCurrent
                  ? 'text-[var(--accent-text)]'
                  : 'text-[var(--vinyl-ink-muted)]',
              ].join(' ')}
            >
              {rowIndex + 1}
            </span>

            {!entry ? (
              <div className="flex min-w-0 flex-1 items-center justify-between gap-2 text-xs text-[var(--vinyl-ink-muted)]">
                <span className={isCurrent ? 'font-medium text-[var(--vinyl-ink)]' : ''}>
                  {isCurrent ? 'Your guess' : ''}
                </span>
                {stepSec !== undefined && (
                  <span
                    className={[
                      'shrink-0 tabular-nums',
                      isCurrent ? 'font-semibold text-[var(--accent-text)]' : '',
                    ].join(' ')}
                  >
                    {formatStepLabel(stepSec)}
                  </span>
                )}
              </div>
            ) : entry.kind === 'skip' ? (
              <div className="flex min-w-0 flex-1 items-center justify-between gap-2 text-[var(--vinyl-ink-muted)]">
                <div className="flex min-w-0 items-center gap-2">
                  <FastForward className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Skipped</span>
                </div>
                {stepSec !== undefined && (
                  <span className="shrink-0 text-xs tabular-nums">
                    {formatStepLabel(stepSec)}
                  </span>
                )}
              </div>
            ) : entry.outcome === 'exact' ? (
              <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <Check
                    className="h-4 w-4 shrink-0 text-[var(--press-jade)]"
                    aria-hidden="true"
                  />
                  <div className="flex min-w-0 flex-col sm:flex-row sm:items-baseline sm:gap-2">
                    <span className="truncate font-semibold text-[var(--vinyl-ink)]">
                      {entry.title}
                    </span>
                    <span className="truncate text-xs text-[var(--vinyl-ink-muted)] sm:text-sm">
                      {entry.artist}
                    </span>
                  </div>
                </div>
                <span className="shrink-0 rounded-full border border-[var(--press-jade)]/25 bg-[var(--sleeve-paper)] px-2 py-0.5 text-[11px] font-semibold text-[var(--press-jade)]">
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
                  <div className="flex min-w-0 flex-col sm:flex-row sm:items-baseline sm:gap-2">
                    <span className="truncate font-medium text-[var(--vinyl-ink)]">
                      {entry.title}
                    </span>
                    <span className="truncate text-xs text-[var(--vinyl-ink-muted)] sm:text-sm">
                      {entry.artist}
                    </span>
                  </div>
                </div>
                <span className="shrink-0 rounded-full border border-[var(--artist-ochre)]/25 bg-[var(--sleeve-paper)] px-2 py-0.5 text-[11px] font-semibold text-[var(--artist-ochre)]">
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
                  <div className="flex min-w-0 flex-col sm:flex-row sm:items-baseline sm:gap-2">
                    <span className="truncate font-medium text-[var(--vinyl-ink)]">
                      {entry.title}
                    </span>
                    <span className="truncate text-xs text-[var(--vinyl-ink-muted)] sm:text-sm">
                      {entry.artist}
                    </span>
                  </div>
                </div>
                <span className="shrink-0 rounded-full bg-[var(--rose-wash)] px-2 py-0.5 text-[11px] font-semibold text-[var(--stylus-red)]">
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
