import { createElement, Fragment, useSyncExternalStore, type ReactNode } from 'react';
import { getLocale, intlLocale, subscribeLocale, type Locale } from './locale';

export interface PluralForms {
  one: string;
  other: string;
}
export interface PolishPluralForms {
  one: string;
  few: string;
  many: string;
  other: string;
}
export type Message = string | PluralForms;
export type Catalog = Readonly<Record<string, Message>>;
export type Translation<E extends Catalog> = { readonly [K in keyof E]: E[K] extends string ? string : PolishPluralForms };

type Placeholders<S> = S extends `${string}{${infer P}}${infer R}` ? P | Placeholders<R> : never;
type ParamNames<M> = M extends string ? Placeholders<M> : M extends PluralForms ? Placeholders<M['one']> | Placeholders<M['other']> | 'count' : never;
export type ParamValue = string | number;
type ArgsOf<M, V> = [ParamNames<M>] extends [never] ? [params?: Record<string, never>] : [params: Record<ParamNames<M>, V>];

export type TFunction<E extends Catalog> = <K extends keyof E & string>(key: K, ...args: ArgsOf<E[K], ParamValue>) => string;
export type RichFunction<E extends Catalog> = <K extends keyof E & string>(key: K, ...args: ArgsOf<E[K], ReactNode>) => ReactNode;

export interface Messages<E extends Catalog> {
  readonly namespace: string;
  t: TFunction<E>;
  tKey: (key: keyof E & string, params?: Readonly<Record<string, ParamValue>>) => string;
  rich: RichFunction<E>;
  useT(): { t: TFunction<E>; rich: RichFunction<E>; locale: Locale };
  readonly catalogs: { readonly en: E; readonly pl: Translation<E> };
}

const registry = new Map<string, { en: Catalog; pl: Catalog }>();

export function registeredCatalogs(): ReadonlyMap<string, { en: Catalog; pl: Catalog }> {
  return registry;
}

const pluralRules = new Map<Locale, Intl.PluralRules>();
const numberFormats = new Map<Locale, Intl.NumberFormat>();

function pluralForm(locale: Locale, count: number, forms: PluralForms | PolishPluralForms): string {
  let rules = pluralRules.get(locale);
  if (!rules) pluralRules.set(locale, (rules = new Intl.PluralRules(intlLocale(locale))));
  const category = rules.select(count);
  const byRule: Partial<Record<Intl.LDMLPluralRule, string>> = forms;
  return byRule[category] ?? forms.other;
}

function formatCount(locale: Locale, count: number): string {
  let nf = numberFormats.get(locale);
  if (!nf) numberFormats.set(locale, (nf = new Intl.NumberFormat(intlLocale(locale))));
  return nf.format(count);
}

function template(locale: Locale, en: Catalog, pl: Catalog, key: string, params: Record<string, unknown> | undefined): string {
  const msg = (locale === 'pl' ? pl[key] : undefined) ?? en[key];
  if (msg === undefined) return key;
  if (typeof msg === 'string') return msg;
  const count = Number(params?.['count'] ?? 0);
  return pluralForm(locale, count, msg);
}

const PLACEHOLDER = /\{(\w+)\}/g;

function paramText(locale: Locale, name: string, value: unknown): string {
  if (name === 'count' && typeof value === 'number') return formatCount(locale, value);
  return value === undefined || value === null ? '' : String(value);
}

export function defineMessages<const E extends Catalog>(namespace: string, en: E, pl: Translation<E>): Messages<E> {
  registry.set(namespace, { en, pl: pl as Catalog });

  const tKey = (key: string, params?: Readonly<Record<string, unknown>>): string => {
    const locale = getLocale();
    const tpl = template(locale, en, pl as Catalog, key, params);
    return params ? tpl.replace(PLACEHOLDER, (whole, name: string) => (name in params ? paramText(locale, name, params[name]) : whole)) : tpl;
  };
  const t = tKey as TFunction<E>;

  const rich = ((key: string, params?: Record<string, unknown>) => {
    const locale = getLocale();
    const tpl = template(locale, en, pl as Catalog, key, params);
    if (!params) return tpl;
    const out: ReactNode[] = [];
    let last = 0;
    for (const m of tpl.matchAll(PLACEHOLDER)) {
      const name = m[1]!;
      if (!(name in params)) continue;
      if (m.index > last) out.push(tpl.slice(last, m.index));
      const value = params[name];
      out.push(typeof value === 'number' || typeof value === 'string' ? paramText(locale, name, value) : createElement(Fragment, { key: `${name}-${m.index}` }, value as ReactNode));
      last = m.index + m[0].length;
    }
    if (last < tpl.length) out.push(tpl.slice(last));
    return createElement(Fragment, null, ...out);
  }) as RichFunction<E>;

  function useT() {
    const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
    return { t, rich, locale };
  }

  return { namespace, t, tKey, rich, useT, catalogs: { en, pl } };
}

export function lazyRecord<K extends string>(keys: readonly K[], label: (key: K) => string): Readonly<Record<K, string>> {
  const out = {} as Record<K, string>;
  for (const k of keys) Object.defineProperty(out, k, { get: () => label(k), enumerable: true });
  return out;
}
