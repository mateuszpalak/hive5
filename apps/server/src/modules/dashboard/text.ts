import { systemMessageI18n, type ServerLocale } from '@hive/contracts';
import { renderServerMessage } from '../../sdk.ts';

const MENTION_MARKUP_RE = /@\[([^\]\n]{1,120})\]\((?:user|agent):[0-9a-f-]{36}\)/gi;

export function stripMentionMarkup(body: string): string {
  return body.replace(MENTION_MARKUP_RE, (_m, name: string) => `@${name}`);
}

export function plainText(body: string, max = 300): string {
  const s = stripMentionMarkup(body).replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function messageBody(locale: ServerLocale, m: { authorKind: string; body: string; metadata: unknown }, viewerId?: string): string {
  const i18n = m.authorKind === 'system' ? systemMessageI18n(m.metadata, viewerId) : null;
  return i18n ? renderServerMessage(locale, i18n) : m.body;
}
