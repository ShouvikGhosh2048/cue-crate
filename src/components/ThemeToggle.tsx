import { Moon, Sun } from 'lucide-react';
import type { ThemeMode } from '../lib/theme';

interface ThemeToggleProps {
  theme: ThemeMode;
  onChange: (next: ThemeMode) => void;
}

export function ThemeToggle({ theme, onChange }: ThemeToggleProps) {
  return (
    <div
      role="group"
      aria-label="Color theme"
      className="inline-flex items-center gap-0.5 rounded-full border border-[var(--border-ink)] bg-[var(--toggle-track)] p-0.5"
    >
      <button
        type="button"
        aria-pressed={theme === 'dark'}
        onClick={() => onChange('dark')}
        className={[
          'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold leading-none transition-colors',
          theme === 'dark'
            ? 'bg-[var(--toggle-active-bg)] text-[var(--toggle-active-fg)]'
            : 'text-[var(--vinyl-ink-muted)] hover:text-[var(--vinyl-ink)]',
        ].join(' ')}
      >
        <Moon className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>Dark</span>
      </button>
      <button
        type="button"
        aria-pressed={theme === 'light'}
        onClick={() => onChange('light')}
        className={[
          'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold leading-none transition-colors',
          theme === 'light'
            ? 'bg-[var(--toggle-active-bg)] text-[var(--toggle-active-fg)]'
            : 'text-[var(--vinyl-ink-muted)] hover:text-[var(--vinyl-ink)]',
        ].join(' ')}
      >
        <Sun className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>Light</span>
      </button>
    </div>
  );
}
