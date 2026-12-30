import { RotateCcw } from 'lucide-react';
import type { CueMode } from '../types/crate';

interface FilterDrawerProps {
  cueMode: CueMode;
  selectedTags: string[];
  availableTags: Array<{ tag: string; count: number }>;
  matchingCount: number;
  totalCount: number;
  hasPendingNextRoundChanges: boolean;
  onChangeCueMode: (mode: CueMode) => void;
  onToggleTag: (tag: string) => void;
  onClearTags: () => void;
  onApplyNow: () => void;
}

const CUE_MODES: Array<{ id: CueMode; label: string; hint: string }> = [
  { id: 'intro', label: 'Intro', hint: 'Always starts at 0:00.' },
  {
    id: 'custom',
    label: 'Custom cue',
    hint: 'Uses each track cueStart from crate.json (falls back to first sound).',
  },
  {
    id: 'random',
    label: 'Random clip',
    hint: 'Picks a random non-silent section inside the song.',
  },
];

export function FilterDrawer({
  cueMode,
  selectedTags,
  availableTags,
  matchingCount,
  totalCount,
  hasPendingNextRoundChanges,
  onChangeCueMode,
  onToggleTag,
  onClearTags,
  onApplyNow,
}: FilterDrawerProps) {
  const activeHint =
    CUE_MODES.find((m) => m.id === cueMode)?.hint ?? '';
  const selectedSet = new Set(selectedTags.map((t) => t.toLowerCase()));

  return (
    <div className="space-y-4 border-b border-[var(--sleeve-rule)] bg-[var(--sleeve-inset)] px-5 py-4 sm:px-6">
      {/* Cue point mode selector */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-semibold text-[var(--vinyl-ink)]">
            Cue start mode
          </span>
          <span className="text-xs text-[var(--vinyl-ink-muted)]">
            {activeHint}
          </span>
        </div>

        <div
          role="radiogroup"
          aria-label="Cue start mode"
          className="inline-flex flex-wrap gap-1.5"
        >
          {CUE_MODES.map((option, index) => {
            const active = cueMode === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                tabIndex={active ? 0 : -1}
                aria-checked={active}
                onKeyDown={(event) => {
                  const delta = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1
                    : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0;
                  if (!delta) return;
                  event.preventDefault();
                  const next = (index + delta + CUE_MODES.length) % CUE_MODES.length;
                  const buttons = event.currentTarget.parentElement?.querySelectorAll('button');
                  buttons?.[next]?.focus();
                  onChangeCueMode(CUE_MODES[next]!.id);
                }}
                onClick={() => onChangeCueMode(option.id)}
                className={[
                  'rounded-md border px-3 py-1.5 text-sm font-medium transition-colors',
                  active
                    ? 'border-[var(--obi-cobalt)] bg-[var(--obi-cobalt)] text-white'
                    : 'border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-paper)] text-[var(--vinyl-ink)] hover:border-[var(--vinyl-ink)]',
                ].join(' ')}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Tag filter chips (OR semantics) */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-semibold text-[var(--vinyl-ink)]">
            Filter by tags
          </span>
          <div className="flex items-center gap-3 text-xs tabular-nums text-[var(--vinyl-ink-muted)]">
            <span>
              {matchingCount} of {totalCount} tracks
            </span>
            {selectedTags.length > 0 && (
              <button
                type="button"
                onClick={onClearTags}
                className="inline-flex items-center gap-1 font-medium text-[var(--obi-cobalt)] hover:underline"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Reset tags
              </button>
            )}
          </div>
        </div>

        {availableTags.length === 0 ? (
          <p className="text-xs text-[var(--vinyl-ink-muted)]">
            This crate has no tags in crate.json. All tracks are included.
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {availableTags.map(({ tag, count }) => {
              const selected = selectedSet.has(tag.toLowerCase());
              return (
                <button
                  key={tag}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onToggleTag(tag)}
                  className={[
                    'inline-flex max-w-full items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium wrap-anywhere transition-colors',
                    selected
                      ? 'border-[var(--vinyl-ink)] bg-[var(--vinyl-ink)] text-[var(--sleeve-paper)]'
                      : 'border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-paper)] text-[var(--vinyl-ink)] hover:border-[var(--vinyl-ink)]',
                  ].join(' ')}
                >
                  <span>{tag}</span>
                  <span
                    className={[
                      'tabular-nums',
                      selected ? 'opacity-75' : 'text-[var(--vinyl-ink-muted)]',
                    ].join(' ')}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {hasPendingNextRoundChanges && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-paper)] px-3 py-2 text-xs text-[var(--vinyl-ink)]">
          <span>Filter or cue-mode changes will apply on the next track.</span>
          {matchingCount > 0 && (
            <button
              type="button"
              onClick={onApplyNow}
              className="font-semibold text-[var(--obi-cobalt)] hover:underline"
            >
              Start new track now
            </button>
          )}
        </div>
      )}
    </div>
  );
}
