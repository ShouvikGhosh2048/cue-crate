import { useLayoutEffect, useRef } from 'react';
import { FolderPlus, X } from 'lucide-react';
import type { LoadedCrate } from '../types/crate';

interface CrateTabsProps {
  crates: LoadedCrate[];
  activeCrateId: string | null;
  onSelectCrate: (crateId: string) => void;
  onCloseCrate: (crateId: string) => void;
  onOpenLoadModal: () => void;
}

export function CrateTabs({
  crates,
  activeCrateId,
  onSelectCrate,
  onCloseCrate,
  onOpenLoadModal,
}: CrateTabsProps) {
  const activeTab = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    activeTab.current?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
  }, [activeCrateId]);

  return (
    <nav
      aria-label="Open crates"
      className="relative z-10 -mb-px flex items-end justify-between gap-2 pt-1"
    >
      <div
        role="tablist"
        aria-label="Music crates"
        className="tab-scroller flex min-w-0 items-end gap-1.5 overflow-x-auto overflow-y-hidden"
      >
        {crates.map((crate, index) => {
          const isActive = crate.id === activeCrateId;
          return (
            <div
              key={crate.id}
              data-active-tab={isActive ? 'true' : undefined}
              className={[
                'group relative flex min-h-10 max-w-[220px] shrink-0 items-center rounded-t-md border border-b-0 transition-colors sm:max-w-[280px]',
                isActive
                  ? 'border-[var(--border-ink)] border-t-[2px] border-t-[var(--obi-cobalt)] bg-[var(--sleeve-paper)] text-[var(--vinyl-ink)]'
                  : 'border-[var(--felt-border)] bg-[var(--felt-mat-edge)] text-[var(--felt-ink-muted)] hover:bg-[var(--felt-mat-edge-hover)] hover:text-[var(--felt-ink)]',
              ].join(' ')}
            >
              <button
                type="button"
                role="tab"
                tabIndex={isActive ? 0 : -1}
                aria-selected={isActive}
                ref={isActive ? activeTab : null}
                onKeyDown={(event) => {
                  let nextIndex: number | null = null;
                  if (event.key === 'ArrowRight') {
                    nextIndex = (index + 1) % crates.length;
                  } else if (event.key === 'ArrowLeft') {
                    nextIndex = (index - 1 + crates.length) % crates.length;
                  } else if (event.key === 'Home') {
                    nextIndex = 0;
                  } else if (event.key === 'End') {
                    nextIndex = crates.length - 1;
                  }
                  if (nextIndex === null) return;
                  event.preventDefault();
                  const tablist = event.currentTarget.closest('[role="tablist"]');
                  const tabs = tablist?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
                  tabs?.[nextIndex]?.focus();
                  onSelectCrate(crates[nextIndex]!.id);
                }}
                onClick={() => onSelectCrate(crate.id)}
                className="flex min-w-0 items-center gap-2 py-2 pl-3.5 pr-1.5 text-sm font-semibold"
              >
                <span className="truncate">{crate.manifest.name}</span>
                <span className="tabular-nums text-xs text-[var(--vinyl-ink-muted)]">
                  {crate.manifest.tracks.length}
                </span>
              </button>

              <button
                type="button"
                aria-label={`Close ${crate.manifest.name}`}
                onClick={() => onCloseCrate(crate.id)}
                className={[
                  'mr-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded transition-colors',
                  isActive
                    ? 'text-[var(--vinyl-ink-muted)] hover:bg-[var(--sleeve-inset)] hover:text-[var(--vinyl-ink)]'
                    : 'text-[var(--felt-ink-muted)] hover:bg-[var(--sleeve-inset-hover)] hover:text-[var(--felt-ink)]',
                ].join(' ')}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>

      <button
        type="button"
        onClick={onOpenLoadModal}
        className="mb-1.5 flex min-h-9 shrink-0 items-center gap-1.5 rounded-md border border-dashed border-[var(--felt-border)] bg-[var(--felt-mat-edge)] px-3 py-1.5 text-xs font-semibold text-[var(--felt-ink)] transition-colors hover:border-[var(--border-ink)] hover:bg-[var(--felt-mat-edge-hover)] sm:text-sm"
      >
        <FolderPlus className="h-4 w-4" aria-hidden="true" />
        <span>Load crate</span>
      </button>
    </nav>
  );
}
