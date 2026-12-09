// Colour theme. The state is "system" (follow the OS) or an explicit "light" / "dark" override,
// saved in localStorage. A click always flips the visible theme: it lands on "system" when the
// system already shows the target theme, and on an override otherwise. OS changes never touch an
// override, so a user who picked light stays in light whatever the OS does afterwards.

export type Theme = 'light' | 'dark';
type State = Theme | 'system';

const KEY = 'deli-slice.theme';
const query = window.matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<(t: Theme) => void>();

function load(): State {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

function save(s: State): void {
  try {
    if (s === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, s);
  } catch { /* storage unavailable: the choice lasts for this visit only */ }
}

let state: State = load();

export const systemTheme = (): Theme => (query.matches ? 'dark' : 'light');
export const effectiveTheme = (): Theme => (state === 'system' ? systemTheme() : state);
export const isOverridden = (): boolean => state !== 'system';

function apply(): void {
  const t = effectiveTheme();
  document.documentElement.dataset.theme = t;
  for (const f of listeners) f(t);
}

export function toggleTheme(): void {
  const target: Theme = effectiveTheme() === 'dark' ? 'light' : 'dark';
  state = target === systemTheme() ? 'system' : target;
  save(state);
  apply();
}

export function onThemeChange(f: (t: Theme) => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

// Only a "system" state follows the OS; an override stays as it is.
query.addEventListener('change', apply);

apply();
