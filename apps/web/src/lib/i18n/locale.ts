import { useEffect, useSyncExternalStore } from 'react';

/**
 * PLQ-478: the app language. English is the base language (every key exists in `en` first) and the
 * default; Polish is a translation. A person picks English, Polski or „System” (the browser / OS
 * language) in Settings → Appearance; the choice is stored in their user settings on the server
 * (`UserSettings.locale`) and cached on this device so the login page and the first paint match.
 */
export const LOCALES = ['en', 'pl'] as const;
export type Locale = (typeof LOCALES)[number];
export type LocalePreference = Locale | 'system';
export const DEFAULT_LOCALE: Locale = 'en';

const KEY = 'hive.locale';
/** the BCP 47 tag handed to `Intl` for each app language */
const INTL_TAG: Record<Locale, string> = { en: 'en-US', pl: 'pl-PL' };

const listeners = new Set<() => void>();

export function isLocale(v: unknown): v is Locale {
  return v === 'en' || v === 'pl';
}

export function parseLocalePreference(v: unknown): LocalePreference | null {
  return isLocale(v) || v === 'system' ? v : null;
}

/** The first browser / OS language the app has, else English. */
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

/** The preference cached on this device (last one applied), or null. */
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

/** The active app language. */
export function getLocale(): Locale {
  return current;
}

export function getLocalePreference(): LocalePreference {
  return preference;
}

/** `Intl` locale tag of the active (or given) app language. */
export function intlLocale(locale: Locale = current): string {
  return INTL_TAG[locale];
}

/** Apply a language preference now (no reload) and remember it on this device. */
export function setLocalePreference(pref: LocalePreference): void {
  try {
    localStorage.setItem(KEY, pref);
  } catch {
    /* ignore: private mode */
  }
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

/** The active language; re-renders the caller when it changes. */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, getLocale, getLocale);
}

export function useLocalePreference(): LocalePreference {
  return useSyncExternalStore(subscribeLocale, getLocalePreference, getLocalePreference);
}

/**
 * Follow the person's server-side setting (another device or tab may change it). Absent = keep
 * what this device has (English unless it was set before).
 */
export function useSyncedLocale(serverPref: unknown): void {
  const pref = parseLocalePreference(serverPref);
  useEffect(() => {
    if (pref && pref !== getLocalePreference()) setLocalePreference(pref);
  }, [pref]);
}

if (typeof window !== 'undefined') {
  // „System” follows a change of the browser language
  window.addEventListener('languagechange', () => {
    if (preference === 'system') setLocalePreference('system');
  });
}
