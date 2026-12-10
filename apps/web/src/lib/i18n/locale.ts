import { useEffect, useSyncExternalStore } from 'react';

export const LOCALES = ['en', 'pl'] as const;
export type Locale = (typeof LOCALES)[number];
export type LocalePreference = Locale | 'system';
export const DEFAULT_LOCALE: Locale = 'en';

const KEY = 'hive.locale';
const INTL_TAG: Record<Locale, string> = { en: 'en-US', pl: 'pl-PL' };

const listeners = new Set<() => void>();

export function isLocale(v: unknown): v is Locale {
  return v === 'en' || v === 'pl';
}

export function parseLocalePreference(v: unknown): LocalePreference | null {
  return isLocale(v) || v === 'system' ? v : null;
}

export function systemLocale(languages: readonly string[] = typeof navigator === 'undefined' ? [] : (navigator.languages ?? [navigator.language])): Locale {
  for (const lang of languages) {
    const base = lang?.toLowerCase().split('-')[0];
    if (isLocale(base)) return base;
  }
  return DEFAULT_LOCALE;
}

export function resolveLocale(pref: LocalePreference | null | undefined): Locale {
  if (pref === 'system') return systemLocale();
  return pref ?? DEFAULT_LOCALE;
}

export function storedLocalePreference(): LocalePreference | null {
  try {
    return parseLocalePreference(localStorage.getItem(KEY));
  } catch {
    return null;
  }
}

let preference: LocalePreference = storedLocalePreference() ?? DEFAULT_LOCALE;
let current: Locale = resolveLocale(preference);
syncDocument();

function syncDocument(): void {
  if (typeof document !== 'undefined') document.documentElement.lang = current;
}

export function getLocale(): Locale {
  return current;
}

export function getLocalePreference(): LocalePreference {
  return preference;
}

export function intlLocale(locale: Locale = current): string {
  return INTL_TAG[locale];
}

export function setLocalePreference(pref: LocalePreference): void {
  try {
    localStorage.setItem(KEY, pref);
  } catch {}
  const next = resolveLocale(pref);
  const changed = next !== current || pref !== preference;
  preference = pref;
  current = next;
  syncDocument();
  if (changed) listeners.forEach((l) => l());
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, getLocale, getLocale);
}

export function useLocalePreference(): LocalePreference {
  return useSyncExternalStore(subscribeLocale, getLocalePreference, getLocalePreference);
}

export function useSyncedLocale(serverPref: unknown): void {
  const pref = parseLocalePreference(serverPref);
  useEffect(() => {
    if (pref && pref !== getLocalePreference()) setLocalePreference(pref);
  }, [pref]);
}

if (typeof window !== 'undefined') {
  window.addEventListener('languagechange', () => {
    if (preference === 'system') setLocalePreference('system');
  });
}
