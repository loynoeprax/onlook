export type StudioThemeMode = 'light' | 'dark';

const STORAGE_KEY = 'seaotter.studio.theme';

export function readStudioTheme(): StudioThemeMode {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // Ignore storage access refusal in restricted views
  }
  return 'light';
}

export function applyStudioTheme(mode: StudioThemeMode): void {
  const root = document.documentElement;
  root.setAttribute('data-theme', mode);
  root.setAttribute('data-astryx-media', mode);
  root.style.colorScheme = mode;
}

export function setStudioTheme(mode: StudioThemeMode): StudioThemeMode {
  applyStudioTheme(mode);
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // Ignore storage write refusal
  }
  window.dispatchEvent(new CustomEvent('seaotter-theme-change', { detail: mode }));
  return mode;
}

export function toggleStudioTheme(): StudioThemeMode {
  const next: StudioThemeMode = readStudioTheme() === 'light' ? 'dark' : 'light';
  return setStudioTheme(next);
}

export function initStudioTheme(): () => void {
  applyStudioTheme(readStudioTheme());
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== STORAGE_KEY) return;
    const mode = event.newValue === 'dark' ? 'dark' : 'light';
    applyStudioTheme(mode);
    window.dispatchEvent(new CustomEvent('seaotter-theme-change', { detail: mode }));
  };
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener('storage', onStorage);
  };
}
