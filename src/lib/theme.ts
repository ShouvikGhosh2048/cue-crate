export type ThemeMode = 'dark' | 'light';

export function getSystemTheme(): ThemeMode {
  try {
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches
    ) {
      return 'dark';
    }
  } catch {
    // Ignore matchMedia errors
  }
  return 'light';
}

export function loadInitialTheme(): ThemeMode {
  return getSystemTheme();
}

let themeSwitchRafId: number | null = null;

export function applyTheme(theme: ThemeMode): void {
  const root = document.documentElement;
  if (root.dataset.theme !== theme) {
    if (
      themeSwitchRafId !== null &&
      typeof window.cancelAnimationFrame === 'function'
    ) {
      window.cancelAnimationFrame(themeSwitchRafId);
      themeSwitchRafId = null;
    }
    root.classList.add('theme-switching');
    root.dataset.theme = theme;
    void root.offsetHeight;
    if (typeof window.requestAnimationFrame === 'function') {
      themeSwitchRafId = window.requestAnimationFrame(() => {
        themeSwitchRafId = null;
        root.classList.remove('theme-switching');
      });
    } else {
      root.classList.remove('theme-switching');
    }
  }
}
