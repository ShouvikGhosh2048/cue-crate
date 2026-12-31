import { useMemo, useState } from 'react';
import { Plus, RotateCcw, Search, X } from 'lucide-react';
import type { CueMode, TagFilterGroups } from '../types/crate';
import { normalizeTagGroups } from '../game/shuffleBag';

interface FilterDrawerProps {
  id?: string;
  cueMode: CueMode;
  tagGroups: TagFilterGroups;
  availableTags: Array<{ tag: string; count: number }>;
  matchingCount: number;
  totalCount: number;
  hasPendingNextRoundChanges: boolean;
  onChangeCueMode: (mode: CueMode) => void;
  onChangeTagGroups: (nextGroups: TagFilterGroups) => void;
  onClearTags: () => void;
  onApplyNow: () => void;
}

const CUE_MODES: Array<{ id: CueMode; label: string; hint: string }> = [
  { id: 'intro', label: 'Intro', hint: 'Starts at 0:00.' },
  {
    id: 'custom',
    label: 'Custom cue',
    hint: "Starts at each track's cueStart, or its first sound.",
  },
  {
    id: 'random',
    label: 'Random clip',
    hint: 'Starts at a random non-silent point.',
  },
];

export function FilterDrawer({
  id,
  cueMode,
  tagGroups,
  availableTags,
  matchingCount,
  totalCount,
  hasPendingNextRoundChanges,
  onChangeCueMode,
  onChangeTagGroups,
  onClearTags,
  onApplyNow,
}: FilterDrawerProps) {
  const [selectedGroupIndex, setSelectedGroupIndex] = useState(0);
  const [draftAndOpen, setDraftAndOpen] = useState(false);
  const [tagSearch, setTagSearch] = useState('');

  const filteredAvailableTags = useMemo(() => {
    const q = tagSearch.trim().toLowerCase();
    if (!q) return availableTags;
    return availableTags.filter(({ tag }) => tag.toLowerCase().includes(q));
  }, [availableTags, tagSearch]);

  const activeHint = CUE_MODES.find((m) => m.id === cueMode)?.hint ?? '';
  const hasDraft = draftAndOpen && tagGroups.length > 0;
  const focusedGroupIndex = hasDraft
    ? tagGroups.length
    : Math.min(selectedGroupIndex, Math.max(0, tagGroups.length - 1));

  const focusedTagSet = new Set(
    (hasDraft ? [] : (tagGroups[focusedGroupIndex] ?? [])).map((t) =>
      t.toLowerCase(),
    ),
  );

  const otherGroupsTagSet = new Set<string>();
  tagGroups.forEach((group, idx) => {
    if (!hasDraft && idx === focusedGroupIndex) return;
    for (const t of group) {
      otherGroupsTagSet.add(t.toLowerCase());
    }
  });

  const handleTogglePaletteTag = (tag: string) => {
    const lower = tag.toLowerCase();

    if (tagGroups.length === 0) {
      setDraftAndOpen(false);
      setSelectedGroupIndex(0);
      onChangeTagGroups([[tag]]);
      return;
    }

    if (hasDraft) {
      const next = normalizeTagGroups([...tagGroups, [tag]]);
      setDraftAndOpen(false);
      setSelectedGroupIndex(Math.max(0, next.length - 1));
      onChangeTagGroups(next);
      return;
    }

    const idx = focusedGroupIndex;
    const currentGroup = tagGroups[idx] ?? [];
    const exists = currentGroup.some((t) => t.toLowerCase() === lower);
    const updatedGroup = exists
      ? currentGroup.filter((t) => t.toLowerCase() !== lower)
      : [...currentGroup, tag];

    const rawNext = tagGroups.map((g, i) => (i === idx ? updatedGroup : g));
    const next = normalizeTagGroups(rawNext);

    if (updatedGroup.length === 0 && next.length > 0) {
      setSelectedGroupIndex(Math.min(idx, next.length - 1));
    }
    onChangeTagGroups(next);
  };

  const handleRemoveTagFromGroup = (groupIndex: number, tag: string) => {
    const lower = tag.toLowerCase();
    const rawNext = tagGroups.map((g, i) =>
      i === groupIndex ? g.filter((t) => t.toLowerCase() !== lower) : g,
    );
    const groupRemoved = (rawNext[groupIndex]?.length ?? 0) === 0;
    const next = normalizeTagGroups(rawNext);
    if (next.length === 0) {
      setDraftAndOpen(false);
      setSelectedGroupIndex(0);
    } else if (!hasDraft) {
      if (groupRemoved && groupIndex < selectedGroupIndex) {
        setSelectedGroupIndex(Math.max(0, selectedGroupIndex - 1));
      } else if (selectedGroupIndex >= next.length) {
        setSelectedGroupIndex(next.length - 1);
      }
    }
    onChangeTagGroups(next);
  };

  const handleRemoveGroup = (groupIndex: number) => {
    const next = normalizeTagGroups(tagGroups.filter((_, i) => i !== groupIndex));
    if (next.length === 0) {
      setDraftAndOpen(false);
      setSelectedGroupIndex(0);
    } else if (!hasDraft) {
      if (groupIndex < selectedGroupIndex) {
        setSelectedGroupIndex(Math.max(0, selectedGroupIndex - 1));
      } else {
        setSelectedGroupIndex(Math.min(selectedGroupIndex, next.length - 1));
      }
    }
    onChangeTagGroups(next);
  };

  const handleResetAllTags = () => {
    setDraftAndOpen(false);
    setSelectedGroupIndex(0);
    onClearTags();
  };

  return (
    <div
      id={id}
      className="space-y-4 border-b border-[var(--sleeve-rule)] bg-[var(--sleeve-inset)] px-5 py-4 sm:px-6"
    >
      {/* Cue point mode selector */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-semibold text-[var(--vinyl-ink)]">
            Cue start
          </span>
          <span className="text-xs text-[var(--vinyl-ink-muted)]">
            {activeHint}
          </span>
        </div>

        <div
          role="radiogroup"
          aria-label="Cue start"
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
                  const delta = ['ArrowRight', 'ArrowDown'].includes(event.key)
                    ? 1
                    : ['ArrowLeft', 'ArrowUp'].includes(event.key)
                      ? -1
                      : 0;
                  if (!delta) return;
                  event.preventDefault();
                  const next = (index + delta + CUE_MODES.length) % CUE_MODES.length;
                  const buttons =
                    event.currentTarget.parentElement?.querySelectorAll('button');
                  buttons?.[next]?.focus();
                  onChangeCueMode(CUE_MODES[next]!.id);
                }}
                onClick={() => onChangeCueMode(option.id)}
                className={[
                  'rounded-md border px-3 py-1.5 text-sm font-medium transition-colors',
                  active
                    ? 'border-[var(--obi-cobalt)] bg-[var(--obi-cobalt)] text-[var(--btn-primary-fg)]'
                    : 'border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-paper)] text-[var(--vinyl-ink)] hover:border-[var(--vinyl-ink)]',
                ].join(' ')}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Tag filter builder: OR within a group, AND across groups */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="text-sm font-semibold text-[var(--vinyl-ink)]">
              Filter by tags
            </span>
            {availableTags.length > 0 && (
              <span className="text-xs text-[var(--vinyl-ink-muted)]">
                {tagGroups.length > 1 || hasDraft
                  ? `Adding to G${focusedGroupIndex + 1}`
                  : 'Matches any selected tag. Add AND to narrow.'}
              </span>
            )}
          </div>
          <div className="flex items-center gap-3 text-xs tabular-nums text-[var(--vinyl-ink-muted)]">
            <span>
              {matchingCount} of {totalCount} tracks
            </span>
            {(tagGroups.length > 0 || hasDraft) && (
              <button
                type="button"
                onClick={handleResetAllTags}
                className="inline-flex items-center gap-1 font-medium text-[var(--accent-text)] hover:underline"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Reset tags
              </button>
            )}
          </div>
        </div>

        {/* Active AND/OR rule strip */}
        {tagGroups.length > 0 && (
          <div
            aria-label="Active tag filter groups"
            className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--sleeve-rule)] bg-[var(--sleeve-paper)] p-2.5"
          >
            {tagGroups.map((group, groupIndex) => {
              const isFocused = !hasDraft && groupIndex === focusedGroupIndex;
              return (
                <div
                  key={groupIndex}
                  className="flex flex-wrap items-center gap-2"
                >
                  {groupIndex > 0 && (
                    <span className="px-0.5 text-xs font-bold text-[var(--accent-text)]">
                      AND
                    </span>
                  )}
                  <div
                    role="group"
                    aria-label={`Tag group ${groupIndex + 1}`}
                    onClick={() => {
                      setDraftAndOpen(false);
                      setSelectedGroupIndex(groupIndex);
                    }}
                    className={[
                      'inline-flex flex-wrap items-center gap-1 rounded-md border px-2 py-1 transition-colors',
                      tagGroups.length > 1 || hasDraft ? 'cursor-pointer' : '',
                      isFocused
                        ? 'border-[var(--obi-cobalt)] bg-[var(--obi-wash-subtle)]'
                        : 'border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-inset)] hover:border-[var(--vinyl-ink)]',
                    ].join(' ')}
                  >
                    {(tagGroups.length > 1 || hasDraft) && (
                      <button
                        type="button"
                        aria-pressed={isFocused}
                        aria-label={`Edit tag group ${groupIndex + 1}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setDraftAndOpen(false);
                          setSelectedGroupIndex(groupIndex);
                        }}
                        className={[
                          'mr-0.5 rounded px-1.5 py-0.5 text-[11px] font-semibold tabular-nums transition-colors',
                          isFocused
                            ? 'bg-[var(--obi-cobalt)] text-[var(--btn-primary-fg)]'
                            : 'bg-[var(--sleeve-paper)] text-[var(--vinyl-ink-muted)] hover:text-[var(--vinyl-ink)]',
                        ].join(' ')}
                      >
                        G{groupIndex + 1}
                      </button>
                    )}

                    {group.map((tag, tagIdx) => (
                      <span key={tag} className="inline-flex items-center gap-1">
                        {tagIdx > 0 && (
                          <span className="px-0.5 text-[11px] font-medium text-[var(--vinyl-ink-muted)]">
                            or
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 rounded bg-[var(--vinyl-ink)] px-2 py-0.5 text-xs font-medium text-[var(--sleeve-paper)]">
                          <span>{tag}</span>
                          <button
                            type="button"
                            aria-label={`Remove ${tag} from group ${groupIndex + 1}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRemoveTagFromGroup(groupIndex, tag);
                            }}
                            className="rounded-sm p-0.5 text-[var(--sleeve-paper)] opacity-80 hover:opacity-100 focus-visible:outline-[var(--sleeve-paper)]"
                          >
                            <X className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </span>
                      </span>
                    ))}
                    {tagGroups.length > 1 && (
                      <button
                        type="button"
                        aria-label={`Remove tag group ${groupIndex + 1}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemoveGroup(groupIndex);
                        }}
                        className="ml-0.5 rounded p-0.5 text-[var(--vinyl-ink-muted)] hover:bg-[var(--sleeve-paper)] hover:text-[var(--stylus-red)]"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}

            {hasDraft && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-0.5 text-xs font-bold text-[var(--accent-text)]">
                  AND
                </span>
                <div
                  role="group"
                  aria-label="New AND tag group"
                  className="inline-flex items-center gap-1.5 rounded-md border border-dashed border-[var(--riso-coral-vivid)] bg-[var(--obi-wash-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--vinyl-ink)]"
                >
                  <span>Pick a tag below…</span>
                  <button
                    type="button"
                    aria-label="Cancel new AND group"
                    onClick={() => setDraftAndOpen(false)}
                    className="rounded p-0.5 hover:bg-[var(--obi-wash)]"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}

            <button
              type="button"
              disabled={hasDraft}
              onClick={() => setDraftAndOpen(true)}
              className="inline-flex items-center gap-1 rounded-md border border-dashed border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-paper)] px-2.5 py-1 text-xs font-semibold text-[var(--vinyl-ink)] transition-colors hover:border-[var(--accent-text)] hover:text-[var(--accent-text)] disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>AND group</span>
            </button>
          </div>
        )}

        {availableTags.length === 0 ? (
          <p className="text-xs text-[var(--vinyl-ink-muted)]">
            No tags in this crate. All tracks included.
          </p>
        ) : (
          <div className="space-y-2">
            {availableTags.length > 18 && (
              <div className="relative flex items-center">
                <Search
                  className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--vinyl-ink-muted)]"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  spellCheck={false}
                  value={tagSearch}
                  onChange={(e) => setTagSearch(e.target.value)}
                  placeholder="Filter tags…"
                  aria-label="Filter available tags"
                  className="w-full rounded-md border border-[var(--sleeve-rule-strong)] bg-[var(--surface-elevated)] py-1.5 pl-8 pr-8 text-xs text-[var(--vinyl-ink)] placeholder:text-[var(--vinyl-ink-muted)] focus:border-[var(--border-ink)]"
                />
                {tagSearch && (
                  <button
                    type="button"
                    aria-label="Clear tag filter"
                    onClick={() => setTagSearch('')}
                    className="absolute right-1.5 rounded p-1 text-[var(--vinyl-ink-muted)] hover:text-[var(--vinyl-ink)]"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            )}

            {filteredAvailableTags.length === 0 ? (
              <p className="text-xs text-[var(--vinyl-ink-muted)]">
                No tags match "{tagSearch}".
              </p>
            ) : (
              <div className="-m-1 flex max-h-40 flex-wrap gap-1.5 overflow-y-auto p-1">
                {filteredAvailableTags.map(({ tag, count }) => {
                  const lower = tag.toLowerCase();
                  const inFocused = focusedTagSet.has(lower);
                  const inOther = !inFocused && otherGroupsTagSet.has(lower);
                  return (
                    <button
                      key={tag}
                      type="button"
                      aria-pressed={inFocused}
                      onClick={() => handleTogglePaletteTag(tag)}
                      className={[
                        'inline-flex max-w-full items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium wrap-anywhere transition-colors',
                        inFocused
                          ? 'border-[var(--vinyl-ink)] bg-[var(--vinyl-ink)] text-[var(--sleeve-paper)]'
                          : inOther
                            ? 'border-[var(--obi-cobalt)] bg-[var(--obi-wash-subtle)] text-[var(--vinyl-ink)] hover:border-[var(--vinyl-ink)]'
                            : 'border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-paper)] text-[var(--vinyl-ink)] hover:border-[var(--vinyl-ink)]',
                      ].join(' ')}
                    >
                      {inOther && (
                        <span
                          aria-hidden="true"
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--obi-cobalt)]"
                        />
                      )}
                      <span>{tag}</span>
                      <span
                        className={[
                          'tabular-nums',
                          inFocused ? 'opacity-75' : 'text-[var(--vinyl-ink-muted)]',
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
        )}
      </div>

      {hasPendingNextRoundChanges && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-paper)] px-3 py-2 text-xs text-[var(--vinyl-ink)]">
          <span>Changes apply on the next track.</span>
          {matchingCount > 0 && (
            <button
              type="button"
              onClick={onApplyNow}
              className="font-semibold text-[var(--accent-text)] hover:underline"
            >
              Start now
            </button>
          )}
        </div>
      )}
    </div>
  );
}
