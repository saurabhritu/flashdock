const STORAGE_KEY = 'flashdock-theme';

type Theme = 'light' | 'dark';

function storedTheme(): Theme | null {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === 'light' || saved === 'dark' ? saved : null;
  } catch {
    return null;
  }
}

function systemTheme(): Theme {
  return typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

function currentTheme(): Theme {
  const attr = document.documentElement.dataset.theme;
  if (attr === 'light' || attr === 'dark') return attr;
  return systemTheme();
}

function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
}

/**
 * Wires the header theme toggle. The initial data-theme is set by the inline
 * script in index.html before first paint; this keeps the button label in sync
 * and follows the OS preference until the user makes an explicit choice.
 */
export function initTheme(toggle: HTMLButtonElement): void {
  const media = window.matchMedia('(prefers-color-scheme: dark)');

  const sync = (): void => {
    const dark = currentTheme() === 'dark';
    toggle.setAttribute('aria-pressed', String(dark));
    toggle.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
    toggle.title = dark ? 'Switch to light theme' : 'Switch to dark theme';
  };

  toggle.addEventListener('click', () => {
    const next: Theme = currentTheme() === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Storage may be unavailable (private mode); the theme still applies for this session.
    }
    sync();
  });

  media.addEventListener('change', () => {
    if (storedTheme()) return;
    applyTheme(systemTheme());
    sync();
  });

  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    applyTheme(storedTheme() ?? systemTheme());
    sync();
  });

  sync();
}
