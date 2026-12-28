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
/** Sun or moon only (Owner 2026-12-28): the icon shows the theme in use, a press changes it. */
export function ThemeSwitch() {
  const theme = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  const { locale } = useLocale();
  const en = locale === 'en-US';
  const dark = theme === 'dark';
  return (
    <button
      id="theme-switch"
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label={en ? 'Dark theme' : 'Tema gelap'}
      className="theme-switch"
      data-tip={
        dark
          ? en
            ? 'Switch to the light theme'
            : 'Ganti ke tema terang'
          : en
            ? 'Switch to the dark theme'
            : 'Ganti ke tema gelap'
      }
      onClick={() => setThemePreference(dark ? 'light' : 'dark')}
    >
      <Icon name={dark ? 'moon' : 'sun'} size={20} />
    </button>
  );
}
