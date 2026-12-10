import type { UserSettings } from './user-settings.ts';
import { SERVER_MESSAGES_EN } from './server-messages.en.ts';
import { SERVER_MESSAGES_PL } from './server-messages.pl.ts';

export type ServerLocale = 'en' | 'pl';

export function serverLocaleOf(settings: Pick<UserSettings, 'locale'> | null | undefined): ServerLocale {
  return settings?.locale === 'pl' ? 'pl' : 'en';
}

export function parseServerLocale(value: unknown): ServerLocale | null {
  const v = Array.isArray(value) ? value[0] : value;
  return v === 'en' || v === 'pl' ? v : null;
}

export interface ServerPluralForms {
  one: string;
  other: string;
}
export interface ServerPolishPluralForms {
  one: string;
  few: string;
  many: string;
  other: string;
}
export type ServerMessageTemplate = string | ServerPluralForms;
export type ServerMessageCatalog = Readonly<Record<string, ServerMessageTemplate>>;
export type ServerTranslation<E extends ServerMessageCatalog> = { readonly [K in keyof E]: E[K] extends string ? string : ServerPolishPluralForms };

export { SERVER_MESSAGES_EN, SERVER_MESSAGES_PL };

type En = typeof SERVER_MESSAGES_EN;
export type ServerMessageKey = keyof En & string;
export type ServerMessageParamValue = string | number;
export type ServerMessageParams = Readonly<Record<string, ServerMessageParamValue>>;

type Placeholders<S> = S extends `${string}{${infer P}}${infer R}` ? P | Placeholders<R> : never;
type ParamNames<M> = M extends string ? Placeholders<M> : M extends ServerPluralForms ? Placeholders<M['one']> | Placeholders<M['other']> | 'count' : never;
type ArgsOf<M> = [ParamNames<M>] extends [never] ? [params?: Record<string, never>] : [params: Record<ParamNames<M>, ServerMessageParamValue>];

export interface ServerMessage {
  readonly key: ServerMessageKey;
  readonly params?: ServerMessageParams;
}

export function sm<K extends ServerMessageKey>(key: K, ...args: ArgsOf<En[K]>): ServerMessage {
  const params = args[0];
  return params && Object.keys(params).length ? { key, params } : { key };
}

export function isServerMessageKey(key: string): key is ServerMessageKey {
  return Object.hasOwn(SERVER_MESSAGES_EN, key);
}

export function isServerMessage(value: unknown): value is ServerMessage {
  return typeof value === 'object' && value !== null && typeof (value as { key?: unknown }).key === 'string' && isServerMessageKey((value as { key: string }).key);
}

const PLACEHOLDER = /\{(\w+)\}/g;
const pluralRules = new Map<ServerLocale, Intl.PluralRules>();

function pick(locale: ServerLocale, forms: ServerPluralForms | ServerPolishPluralForms, count: number): string {
  let rules = pluralRules.get(locale);
  if (!rules) pluralRules.set(locale, (rules = new Intl.PluralRules(locale === 'pl' ? 'pl-PL' : 'en-US')));
  const category = rules.select(count);
  const byRule: Partial<Record<Intl.LDMLPluralRule, string>> = forms;
  return byRule[category] ?? forms.other;
}

export function localizeKindParams(params: ServerMessageParams | undefined, label: (key: ServerMessageKey) => string): ServerMessageParams | undefined {
  if (!params) return params;
  let out: Record<string, ServerMessageParamValue> | null = null;
  for (const [name, value] of Object.entries(params)) {
    if (!name.endsWith('Kind') || typeof value !== 'string') continue;
    const key = `catalogKind.${value}`;
    if (!isServerMessageKey(key)) continue;
    out ??= { ...params };
    out[name] = label(key);
  }
  return out ?? params;
}

export function renderServerMessage(locale: ServerLocale, message: ServerMessage): string {
  const { key } = message;
  const params = localizeKindParams(message.params, (k) => renderServerMessage(locale, { key: k }));
  const pl: Partial<Record<string, ServerMessageTemplate | ServerPolishPluralForms>> = SERVER_MESSAGES_PL;
  const en: Partial<Record<string, ServerMessageTemplate>> = SERVER_MESSAGES_EN;
  const msg = (locale === 'pl' ? pl[key] : undefined) ?? en[key];
  if (msg === undefined) return key;
  const template = typeof msg === 'string' ? msg : pick(locale, msg, Number(params?.['count'] ?? 0));
  if (!params) return template;
  return template.replace(PLACEHOLDER, (whole, name: string) => {
    const value = params[name];
    return value === undefined ? whole : String(value);
  });
}

export type Localizable = string | ServerMessage;

export function renderLocalizable(locale: ServerLocale, text: Localizable): string {
  return typeof text === 'string' ? text : renderServerMessage(locale, text);
}

export interface SystemMessageI18n {
  key: ServerMessageKey;
  params?: ServerMessageParams;
}

export function systemMessageI18n(metadata: unknown, viewerId?: string | null): SystemMessageI18n | null {
  if (typeof metadata !== 'object' || metadata === null) return null;
  const forViewer = viewerId ? (metadata as { i18nFor?: Record<string, unknown> }).i18nFor : undefined;
  const own = forViewer && typeof forViewer === 'object' ? systemMessageI18n({ i18n: forViewer[viewerId!] }) : null;
  if (own) return own;
  const raw = (metadata as { i18n?: unknown }).i18n;
  if (!isServerMessage(raw)) return null;
  const params = (raw as { params?: unknown }).params;
  if (params !== undefined && (typeof params !== 'object' || params === null)) return null;
  return params ? { key: raw.key, params: params as ServerMessageParams } : { key: raw.key };
}
