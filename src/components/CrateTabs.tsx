import { useLayoutEffect, useRef } from 'react';
import { FolderPlus } from 'lucide-react';
import type { StoredCrate } from '../types/crate';

interface CrateTabsProps {
  crates: StoredCrate[];
  activeCrateId: string | null;
  onSelectCrate: (crateId: string) => void;
  onOpenLoadModal: () => void;
}

export function CrateTabs({
  crates,
  activeCrateId,
  onSelectCrate,
  onOpenLoadModal,
}: CrateTabsProps) {
  const activeTab = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    activeTab.current?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
  }, [activeCrateId]);

  return (
    <nav
      aria-label="Saved crates"
      className="relative z-10 -mb-px flex items-end justify-between gap-1.5 pt-1"
    >
      <div role="tablist" aria-label="Music crates" className="tab-scroller flex min-w-0 items-end gap-1.5 overflow-x-auto overflow-y-hidden">
        {crates.map((crate, index) => {
          const isActive = crate.id === activeCrateId;
          return (
            <button
              key={crate.id}
              type="button"
              role="tab"
              tabIndex={isActive ? 0 : -1}
              aria-selected={isActive}
              ref={isActive ? activeTab : null}
              onKeyDown={(event) => {
                const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
                if (!delta) return;
                event.preventDefault();
                const next = (index + delta + crates.length) % crates.length;
                const tabs = event.currentTarget.parentElement?.querySelectorAll('button');
                tabs?.[next]?.focus();
                onSelectCrate(crates[next]!.id);
              }}
              onClick={() => onSelectCrate(crate.id)}
              className={[
                'group relative flex max-w-[200px] sm:max-w-[260px] shrink-0 items-center gap-2 rounded-t-md border border-b-0 px-3.5 py-2 text-sm font-medium transition-colors',
                isActive
                  ? 'border-[rgba(23,28,25,0.14)] bg-[var(--sleeve-paper)] text-[var(--vinyl-ink)]'
                  : 'border-[rgba(234,232,225,0.16)] bg-[var(--felt-mat-edge)] text-[rgba(234,232,225,0.84)] hover:bg-[#233f34] hover:text-[var(--sleeve-paper)]',
              ].join(' ')}
            >
              <span className="truncate">{crate.manifest.name}</span>
              <span
                className={[
                  'tabular-nums text-xs',
                  isActive
                    ? 'text-[var(--vinyl-ink-muted)]'
                    : 'text-[rgba(234,232,225,0.62)]',
                ].join(' ')}
              >
                {crate.manifest.tracks.length}
              </span>
            </button>
          );
        })}
      </div>

      <button
        type="button"
        onClick={onOpenLoadModal}
        className="flex shrink-0 items-center gap-1.5 rounded-t-md border border-b-0 border-[rgba(234,232,225,0.22)] bg-[var(--felt-mat-edge)] px-3.5 py-2 text-sm font-medium text-[var(--sleeve-paper)] transition-colors hover:bg-[#244236]"
      >
        <FolderPlus className="h-4 w-4" aria-hidden="true" />
        <span>Load crate</span>
      </button>
    </nav>
  );
}
