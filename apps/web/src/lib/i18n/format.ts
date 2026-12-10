import { getLocale, intlLocale } from './locale';

export type DateInput = Date | string | number;

const dateFormats = new Map<string, Intl.DateTimeFormat>();
const numberFormats = new Map<string, Intl.NumberFormat>();

function toDate(value: DateInput): Date {
  return value instanceof Date ? value : new Date(value);
}

export function dateTimeFormat(options: Intl.DateTimeFormatOptions = {}): Intl.DateTimeFormat {
  const tag = intlLocale();
  const key = `${tag}|${JSON.stringify(options)}`;
  let f = dateFormats.get(key);
  if (!f) dateFormats.set(key, (f = new Intl.DateTimeFormat(tag, options)));
  return f;
}

export function numberFormat(options: Intl.NumberFormatOptions = {}): Intl.NumberFormat {
  const tag = intlLocale();
  const key = `${tag}|${JSON.stringify(options)}`;
  let f = numberFormats.get(key);
  if (!f) numberFormats.set(key, (f = new Intl.NumberFormat(tag, options)));
  return f;
}

export function formatDateParts(value: DateInput, options: Intl.DateTimeFormatOptions): string {
  const d = toDate(value);
  return Number.isNaN(d.getTime()) ? '' : dateTimeFormat(options).format(d);
}

export function formatDate(value: DateInput, options: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'numeric', day: 'numeric' }): string {
  return formatDateParts(value, options);
}

export function formatTime(value: DateInput, options: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' }): string {
  return formatDateParts(value, options);
}

export function formatDateTime(
  value: DateInput,
  options: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' },
): string {
  return formatDateParts(value, options);
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return numberFormat(options).format(value);
}

export function formatRelative(value: number, unit: Intl.RelativeTimeFormatUnit, options: Intl.RelativeTimeFormatOptions = { numeric: 'auto' }): string {
  return new Intl.RelativeTimeFormat(intlLocale(), options).format(value, unit);
}

export function formatList(items: readonly string[], options: Intl.ListFormatOptions = { type: 'conjunction' }): string {
  return new Intl.ListFormat(intlLocale(), options).format(items);
}

export function compareText(a: string, b: string): number {
  return a.localeCompare(b, getLocale());
}
