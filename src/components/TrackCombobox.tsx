import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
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
    setActiveIndex(0);
  }, [query]);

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

    const firstSelectable = matches.find((m) => !m.alreadyGuessed);
    if (query.trim() && firstSelectable) {
      onSubmitGuess(firstSelectable.track);
      setSelectedTrack(null);
      setQuery('');
      setIsOpen(false);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        setActiveIndex(0);
      } else if (matches.length > 0) {
        setActiveIndex((prev) => (prev + 1) % matches.length);
      }
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        setActiveIndex(Math.max(0, matches.length - 1));
      } else if (matches.length > 0) {
        setActiveIndex((prev) => (prev - 1 + matches.length) % matches.length);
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

  const canSubmit =
    !disabled &&
    ((selectedTrack !== null && !guessedTrackIds.has(selectedTrack.id)) ||
      (query.trim().length > 0 && matches.some((m) => !m.alreadyGuessed)));

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <div className="relative">
        <label htmlFor={`${listboxId}-input`} className="sr-only">
          Search for a track or artist
        </label>
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute left-3.5 h-4 w-4 text-[var(--vinyl-ink-muted)]"
            aria-hidden="true"
          />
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
            disabled={disabled}
            value={query}
            placeholder="Search track or artist (press /)"
            onFocus={() => setIsOpen(true)}
            onClick={() => setIsOpen(true)}
            onBlur={() => setIsOpen(false)}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedTrack(null);
              setIsOpen(true);
            }}
            onKeyDown={handleKeyDown}
            className="w-full rounded-md border border-[var(--sleeve-rule-strong)] bg-white py-2.5 pl-10 pr-9 text-base text-[var(--vinyl-ink)] placeholder:text-[var(--vinyl-ink-muted)] focus:border-[var(--obi-cobalt)] disabled:cursor-not-allowed disabled:opacity-50"
          />
          {query && !disabled && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setQuery('');
                setSelectedTrack(null);
                inputRef.current?.focus();
              }}
              className="absolute right-2.5 rounded p-1 text-[var(--vinyl-ink-muted)] hover:text-[var(--vinyl-ink)]"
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
            className="absolute bottom-full z-30 mb-1 max-h-64 w-full overflow-y-auto rounded-md border border-[var(--sleeve-rule-strong)] bg-white py-1 shadow-lg"
          >
            {matches.length === 0 ? (
              <li className="px-3.5 py-2.5 text-sm text-[var(--vinyl-ink-muted)]">
                No matching tracks in this crate.
              </li>
            ) : (
              matches.map((match, index) => {
                const isActive = index === activeIndex;
                return (
                  <li
                    key={match.track.id}
                    id={`${listboxId}-opt-${match.track.id}`}
                    role="option"
                    aria-selected={selectedTrack?.id === match.track.id}
                    aria-disabled={match.alreadyGuessed}
                    onMouseMove={() => setActiveIndex(index)}
                    onClick={() => selectCandidate(match.track)}
                    className={[
                      'flex items-center justify-between gap-3 px-3.5 py-2 text-sm',
                      match.alreadyGuessed ? 'cursor-not-allowed' : 'cursor-pointer',
                      isActive
                        ? 'bg-[rgba(30,74,217,0.1)] text-[var(--vinyl-ink)] inset-ring-2 inset-ring-[var(--obi-cobalt)]'
                        : match.alreadyGuessed ? 'bg-[var(--sleeve-paper)]' : '',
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
                    {match.alreadyGuessed && (
                      <span className="shrink-0 text-xs font-medium text-[var(--vinyl-ink-muted)]">
                        Guessed
                      </span>
                    )}
                  </li>
                );
              })
            )}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onSkip}
          disabled={disabled}
          className="rounded-md border border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-inset)] px-4 py-2 text-sm font-medium text-[var(--vinyl-ink)] transition-colors hover:border-[var(--vinyl-ink)] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {skipIncrement !== null ? `Skip (+${skipIncrement}s)` : 'Give up'}
        </button>

        <button
          type="submit"
          disabled={!canSubmit}
          className="rounded-md bg-[var(--obi-cobalt)] px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-[var(--obi-cobalt-hover)] disabled:cursor-not-allowed disabled:opacity-45"
        >
          Guess track
        </button>
      </div>
    </form>
  );
}
