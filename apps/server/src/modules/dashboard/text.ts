import { systemMessageI18n, type ServerLocale } from '@hive/contracts';
import { renderServerMessage } from '../../sdk.ts';

/** `@[Ala](user:…)` → `@Ala` (same markup as the chat module). */
const MENTION_MARKUP_RE = /@\[([^\]\n]{1,120})\]\((?:user|agent):[0-9a-f-]{36}\)/gi;

/** Replaces chat mention markup with a readable `@name`; keeps everything else as is. */
export function stripMentionMarkup(body: string): string {
  return body.replace(MENTION_MARKUP_RE, (_m, name: string) => `@${name}`);
}

/** One readable line: mention markup → `@name`, whitespace collapsed, cut to `max` characters. */
export function plainText(body: string, max = 300): string {
  const s = stripMentionMarkup(body).replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * A stored chat message's text in the viewer's language (PLQ-485, PLQ-491): a system message with a
 * known `metadata.i18n` is rendered from it; any other message, and a system message without it
 * (older rows), keeps its stored body. `viewerId` picks the reader's own version (`metadata.i18nFor`).
 */
export function messageBody(locale: ServerLocale, m: { authorKind: string; body: string; metadata: unknown }, viewerId?: string): string {
  const i18n = m.authorKind === 'system' ? systemMessageI18n(m.metadata, viewerId) : null;
  return i18n ? renderServerMessage(locale, i18n) : m.body;
}
