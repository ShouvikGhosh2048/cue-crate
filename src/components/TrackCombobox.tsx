import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import type { TrackItem } from '../types/crate';
import { searchTracks } from '../lib/search';

interface TrackComboboxProps {
  tracks: TrackItem[];
  guessedTrackIds: ReadonlySet<string>;
  skipIncrement: number | null;
  disabled: boolean;
  onSubmitGuess: (track: TrackItem) => void;
  onSkip: () => void;
}

export function TrackCombobox({
  tracks,
  guessedTrackIds,
  skipIncrement,
  disabled,
  onSubmitGuess,
  onSkip,
}: TrackComboboxProps) {
  const [query, setQuery] = useState('');
  const [selectedTrack, setSelectedTrack] = useState<TrackItem | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const listboxId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const matches = useMemo(
    () => searchTracks(tracks, query, guessedTrackIds, 10),
    [tracks, query, guessedTrackIds],
  );

  useEffect(() => {
    const firstSelectableIndex = matches.findIndex((m) => !m.alreadyGuessed);
    setActiveIndex(firstSelectableIndex >= 0 ? firstSelectableIndex : 0);
  }, [query, matches]);

  // Keep keyboard navigation inside the popup without scrolling the page.
  useLayoutEffect(() => {
    const list = listRef.current;
    const option = list?.children[activeIndex] as HTMLElement | undefined;
    if (!list || !option) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom - list.clientHeight;
    }
  }, [activeIndex, isOpen, matches]);

  // '/' keyboard shortcut focuses the search box when idle
  useEffect(() => {
    const handleGlobalKey = (event: KeyboardEvent) => {
      if (disabled || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key === '/') {
        event.preventDefault();
        inputRef.current?.focus();
        setIsOpen(true);
      }
    };
    window.addEventListener('keydown', handleGlobalKey);
    return () => window.removeEventListener('keydown', handleGlobalKey);
  }, [disabled]);

  const selectCandidate = (track: TrackItem) => {
    if (guessedTrackIds.has(track.id)) return;
    setSelectedTrack(track);
    setQuery(`${track.artist} - ${track.title}`);
    setIsOpen(false);
  };

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (disabled) return;

    if (selectedTrack && !guessedTrackIds.has(selectedTrack.id)) {
      onSubmitGuess(selectedTrack);
      setSelectedTrack(null);
      setQuery('');
      setIsOpen(false);
      return;
    }

    const activeMatch = matches[activeIndex];
    const targetMatch =
      activeMatch && !activeMatch.alreadyGuessed
        ? activeMatch
        : matches.find((m) => !m.alreadyGuessed);
    if (query.trim() && targetMatch) {
      onSubmitGuess(targetMatch.track);
      setSelectedTrack(null);
      setQuery('');
      setIsOpen(false);
    }
  };

  const findNextNavIndex = (fromIndex: number, delta: 1 | -1): number => {
    if (matches.length === 0) return 0;
    const hasSelectable = matches.some((m) => !m.alreadyGuessed);
    let next = (fromIndex + delta + matches.length) % matches.length;
    if (!hasSelectable) return next;
    for (let step = 0; step < matches.length; step++) {
      if (!matches[next]?.alreadyGuessed) return next;
      next = (next + delta + matches.length) % matches.length;
    }
    return next;
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        const firstSelectable = matches.findIndex((m) => !m.alreadyGuessed);
        setActiveIndex(firstSelectable >= 0 ? firstSelectable : 0);
      } else if (matches.length > 0) {
        setActiveIndex((prev) => findNextNavIndex(prev, 1));
      }
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        setActiveIndex(findNextNavIndex(0, -1));
      } else if (matches.length > 0) {
        setActiveIndex((prev) => findNextNavIndex(prev, -1));
      }
      return;
    }

    if (event.key === 'Escape') {
      if (isOpen) {
        event.preventDefault();
        setIsOpen(false);
      }
      return;
    }

    if (event.key === 'Enter') {
      event.preventDefault();
      if (isOpen) {
        const match = matches[activeIndex];
        if (match && !match.alreadyGuessed) selectCandidate(match.track);
      } else {
        handleSubmit();
      }
    }
  };

  const activeOptionId =
    isOpen && matches[activeIndex]
      ? `${listboxId}-opt-${matches[activeIndex]!.track.id}`
      : undefined;

  const isLockedSelection =
    selectedTrack !== null && !guessedTrackIds.has(selectedTrack.id);

  const canSubmit =
    !disabled &&
    (isLockedSelection ||
      (query.trim().length > 0 && matches.some((m) => !m.alreadyGuessed)));

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <div className="relative">
        <label htmlFor={`${listboxId}-input`} className="sr-only">
          Search for a track or artist
        </label>
        <div className="relative flex items-center">
          {isLockedSelection ? (
            <Check
              className="pointer-events-none absolute left-3.5 h-4 w-4 text-[var(--press-jade)]"
              aria-hidden="true"
            />
          ) : (
            <Search
              className="pointer-events-none absolute left-3.5 h-4 w-4 text-[var(--vinyl-ink-muted)]"
              aria-hidden="true"
            />
          )}
          <input
            ref={inputRef}
            id={`${listboxId}-input`}
            type="text"
            role="combobox"
            aria-expanded={isOpen}
            aria-controls={isOpen ? listboxId : undefined}
            aria-autocomplete="list"
            aria-activedescendant={activeOptionId}
            autoComplete="off"
            spellCheck={false}
            data-locked={isLockedSelection || undefined}
            disabled={disabled}
            value={query}
            placeholder="Search track or artist"
            onFocus={() => setIsOpen(true)}
            onClick={() => setIsOpen(true)}
            onBlur={() => setIsOpen(false)}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedTrack(null);
              setIsOpen(true);
            }}
            onKeyDown={handleKeyDown}
            className={[
              'w-full rounded-md border bg-[var(--surface-elevated)] py-2.5 pl-10 pr-10 text-base text-[var(--vinyl-ink)] placeholder:text-[var(--vinyl-ink-muted)] focus:border-[var(--border-ink)] disabled:cursor-not-allowed disabled:opacity-50',
              isLockedSelection
                ? 'border-[var(--press-jade)]'
                : 'border-[var(--sleeve-rule-strong)]',
            ].join(' ')}
          />
          {!query && !disabled && (
            <kbd
              aria-hidden="true"
              className="pointer-events-none absolute right-3 hidden rounded border border-[var(--sleeve-rule)] bg-[var(--sleeve-inset)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--vinyl-ink-muted)] sm:inline-flex"
            >
              /
            </kbd>
          )}
          {query && !disabled && (
            <button
              type="button"
              aria-label="Clear search"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setQuery('');
                setSelectedTrack(null);
                setIsOpen(true);
                inputRef.current?.focus();
              }}
              className="absolute right-1.5 rounded p-2 text-[var(--vinyl-ink-muted)] hover:text-[var(--vinyl-ink)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {isOpen && !disabled && (
          <ul
            ref={listRef}
            id={listboxId}
            tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()}
            role="listbox"
            aria-label="Matching tracks"
            className="absolute bottom-full z-30 mb-1 max-h-64 w-full overflow-y-auto rounded-md border border-[var(--border-ink)] bg-[var(--surface-elevated)] py-1 shadow-md"
          >
            {matches.length === 0 ? (
              <li className="px-3.5 py-2.5 text-sm text-[var(--vinyl-ink-muted)]">
                No matching tracks.
              </li>
            ) : (
              matches.map((match, index) => {
                const isActive = index === activeIndex;
                const isSelected = selectedTrack?.id === match.track.id;
                return (
                  <li
                    key={match.track.id}
                    id={`${listboxId}-opt-${match.track.id}`}
                    role="option"
                    aria-selected={isActive || isSelected}
                    aria-disabled={match.alreadyGuessed}
                    onMouseMove={() => {
                      if (!match.alreadyGuessed) setActiveIndex(index);
                    }}
                    onClick={() => selectCandidate(match.track)}
                    className={[
                      'flex items-center justify-between gap-3 px-3.5 py-2 text-sm',
                      match.alreadyGuessed
                        ? 'cursor-not-allowed opacity-55'
                        : 'cursor-pointer',
                      isActive
                        ? match.alreadyGuessed
                          ? 'bg-[var(--sleeve-paper)] inset-ring-1 inset-ring-[var(--sleeve-rule-strong)]'
                          : 'bg-[var(--obi-wash)] text-[var(--vinyl-ink)] inset-ring-2 inset-ring-[var(--border-ink)]'
                        : match.alreadyGuessed
                          ? 'bg-[var(--sleeve-paper)]'
                          : '',
                    ].join(' ')}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">
                        {match.track.title}
                      </div>
                      <div className="truncate text-xs text-[var(--vinyl-ink-muted)]">
                        {match.track.artist}
                        {match.needsDisambiguation && match.track.album
                          ? ` (${match.track.album})`
                          : ''}
                      </div>
                    </div>
                    {match.alreadyGuessed ? (
                      <span className="shrink-0 text-xs font-medium text-[var(--vinyl-ink-muted)]">
                        Guessed
                      </span>
                    ) : isSelected ? (
                      <Check
                        className="h-4 w-4 shrink-0 text-[var(--press-jade)]"
                        aria-hidden="true"
                      />
                    ) : null}
                  </li>
                );
              })
            )}
          </ul>
        )}
      </div>

      <div className="flex items-center justify-between gap-2.5 sm:gap-3">
        <button
          type="button"
          onClick={onSkip}
          disabled={disabled}
          className={[
            'min-h-11 flex-1 rounded-md border px-4 py-2.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 sm:flex-none',
            skipIncrement === null
              ? 'border-[var(--stylus-red)] bg-[var(--rose-wash)] font-semibold text-[var(--stylus-red)] hover:bg-[var(--stylus-red)] hover:text-[var(--btn-danger-fg)]'
              : 'border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-inset)] text-[var(--vinyl-ink)] hover:border-[var(--vinyl-ink)] hover:bg-[var(--sleeve-inset-hover)]',
          ].join(' ')}
        >
          {skipIncrement !== null ? `Skip (+${skipIncrement}s)` : 'Give up'}
        </button>

        <button
          type="submit"
          disabled={!canSubmit}
          className="riso-btn-primary min-h-11 flex-1 rounded-md px-5 py-2.5 text-sm font-bold transition-all disabled:cursor-not-allowed disabled:opacity-45 sm:flex-none"
        >
          Guess track
        </button>
      </div>
    </form>
  );
}
