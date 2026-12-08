import type { UserSettings } from './domain.ts';
import { SERVER_MESSAGES_EN } from './server-messages.en.ts';
import { SERVER_MESSAGES_PL } from './server-messages.pl.ts';

/**
 * PLQ-485 (D42): text the server produces for people, in English and Polish.
 *
 * - **API errors** carry a stable message key and its params next to the English text
 *   (`ApiErrorBody.error.key` / `params`). The web translates the key through this catalog and falls
 *   back to the server text for a key it does not know. Keys without a dot are API errors.
 * - **Text the server must render** (notifications to one person, system messages in chat, names
 *   and descriptions it seeds) is rendered with `renderServerMessage` in the recipient's language
 *   (`serverLocaleOf(settings)`). A system chat message, which many people read, stores its key and
 *   params in `metadata.i18n` so every reader sees it in their own language; its body is English.
 *
 * Catalog rules match the web catalogs (`apps/web/src/lib/i18n`): English is the base, Polish has
 * every key and the same `{placeholders}`, plural entries take `count` (Polish: one / few / many /
 * other), no em dash. Never rename a key (clients and stored messages refer to it); add a new one.
 */

/** The languages the server writes in (D42). */
export type ServerLocale = 'en' | 'pl';

/**
 * The language of a person: `UserSettings.locale` 'pl' is Polish; 'en', 'system' (the browser
 * language, unknown on the server) and not set are English, the default (D42, PLQ-486).
 */
export function serverLocaleOf(settings: Pick<UserSettings, 'locale'> | null | undefined): ServerLocale {
  return settings?.locale === 'pl' ? 'pl' : 'en';
}

/** A language a client asked for (`LOCALE_HEADER`), or null when it is missing or not one the server writes. */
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
/** The Polish catalog for the English one: the same keys, Polish plural forms. */
export type ServerTranslation<E extends ServerMessageCatalog> = { readonly [K in keyof E]: E[K] extends string ? string : ServerPolishPluralForms };

export { SERVER_MESSAGES_EN, SERVER_MESSAGES_PL };

type En = typeof SERVER_MESSAGES_EN;
export type ServerMessageKey = keyof En & string;
export type ServerMessageParamValue = string | number;
export type ServerMessageParams = Readonly<Record<string, ServerMessageParamValue>>;

type Placeholders<S> = S extends `${string}{${infer P}}${infer R}` ? P | Placeholders<R> : never;
type ParamNames<M> = M extends string ? Placeholders<M> : M extends ServerPluralForms ? Placeholders<M['one']> | Placeholders<M['other']> | 'count' : never;
type ArgsOf<M> = [ParamNames<M>] extends [never] ? [params?: Record<string, never>] : [params: Record<ParamNames<M>, ServerMessageParamValue>];

/** A message key with its params: rendered later, in the language of whoever reads it. */
export interface ServerMessage {
  readonly key: ServerMessageKey;
  readonly params?: ServerMessageParams;
}

/** `sm('runNotFound')`, `sm('channelAlreadyExists', { name })`: a typed message reference. */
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

/**
 * PLQ-490: a param whose name ends in `Kind` (`itemKind`, `byKind`) and whose value is a marketplace
 * catalog kind (`skill`, `app`, …) is shown with its label in the reader's language
 * (`catalogKind.<kind>`), so a message about a catalog item reads naturally in Polish too. Any other
 * value stays as it is. `label` renders a key in the reader's language.
 */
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

/** The text of a message in `locale` (Polish falls back to English, an unknown key to itself). */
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

/** Text that is either already final (user content, an upstream error) or a message to render. */
export type Localizable = string | ServerMessage;

export function renderLocalizable(locale: ServerLocale, text: Localizable): string {
  return typeof text === 'string' ? text : renderServerMessage(locale, text);
}

/**
 * What a system chat message stores in `metadata.i18n`, so each reader sees it in their language.
 * The message body keeps the English text (search, transcripts for agents, older clients).
 */
export interface SystemMessageI18n {
  key: ServerMessageKey;
  params?: ServerMessageParams;
}

/**
 * `metadata.i18n` of a stored message, when it is a known message key. A message may carry a
 * version for one reader in `metadata.i18nFor[<userId>]` (e.g. the person who sent a handoff
 * request sees "sent", not "Accept or reject"); with `viewerId` that version wins.
 */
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
