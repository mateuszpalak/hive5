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
