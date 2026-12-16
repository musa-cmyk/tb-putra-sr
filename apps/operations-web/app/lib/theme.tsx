'use client';
import { Icon } from '../components/icons';
import { useEffect, useSyncExternalStore } from 'react';
import { useLocale } from './i18n';
export type Theme = 'light' | 'dark';
export const themePreferenceKey = 'tbpsr-theme-v1';
const themeEvent = 'tbpsr-theme-change';
const normalize = (value: string | null): Theme => (value === 'dark' ? 'dark' : 'light');
function savedTheme(): Theme {
  try {
    return normalize(window.localStorage.getItem(themePreferenceKey));
  } catch {
    return 'light';
  }
}
function snapshot(): Theme {
  return normalize(document.documentElement.getAttribute('data-theme'));
}
function serverSnapshot(): Theme {
  return 'light';
}
function apply(theme: Theme) {
  document.documentElement.setAttribute('data-theme', theme);
  window.dispatchEvent(new Event(themeEvent));
}
function subscribe(notify: () => void) {
  window.addEventListener(themeEvent, notify);
  return () => window.removeEventListener(themeEvent, notify);
}
export function setThemePreference(theme: Theme) {
  try {
    window.localStorage.setItem(themePreferenceKey, theme);
  } catch {
    /* Pilihan tetap berlaku di tab jika storage browser tidak tersedia. */
  }
  apply(theme);
}
export function ThemeInitializer() {
  useEffect(() => {
    apply(savedTheme());
    const onStorage = (event: StorageEvent) => {
      if (event.key === themePreferenceKey || event.key === null) apply(normalize(event.newValue));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  return null;
}
export function ThemeSwitch({ compact = false }: { compact?: boolean } = {}) {
  const theme = useSyncExternalStore(subscribe, snapshot, serverSnapshot),
    { t } = useLocale();
  return (
    <div
      className={
        compact ? 'language-switch theme-switch compact-switch' : 'language-switch theme-switch'
      }
    >
      {compact ? <Icon name={theme === 'dark' ? 'moon' : 'sun'} size={18} /> : null}
      <label htmlFor="theme-select" className={compact ? 'sr-only' : undefined}>
        {t('theme')}
      </label>
      <select
        id="theme-select"
        value={theme}
        onChange={(event) => setThemePreference(normalize(event.target.value))}
      >
        <option value="light">{t('lightTheme')}</option>
        <option value="dark">{t('darkTheme')}</option>
      </select>
    </div>
  );
}
