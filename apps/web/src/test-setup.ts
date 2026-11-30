import { setLocalePreference } from '@/lib/i18n';

/**
 * PLQ-478: web tests run in one fixed language. Polish keeps the existing assertions on UI text
 * (`getByRole('button', { name: 'Zapisz' })`); tests of the English copy switch with
 * `setLocalePreference('en')` and restore it after.
 */
setLocalePreference('pl');
