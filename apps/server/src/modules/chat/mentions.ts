import type { Mention, MemberKind } from '@hive/contracts';

/**
 * Mentions are stored inline in the message body with a markdown-like markup that degrades
 * gracefully in any markdown renderer:
 *
 *   @[Ala Kowalska](user:7c1e…)     @[Code Reviewer](agent:91aa…)
 *
 * Agents (and scripts) may also write a plain `@slug` — the service resolves those against the
 * org's agent slugs (see `resolvePlainMentions`).
 */
export const MENTION_RE = /@\[([^\]\n]{1,120})\]\((user|agent):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/gi;

/** `@slug` not preceded by a word char / `[` and not followed by `](` (already markup). */
const PLAIN_RE = /(^|[^\w@[\]])@([a-z0-9][a-z0-9._-]{0,62}[a-z0-9]|[a-z0-9])(?![\w-]*\]\()/gi;

export function mentionMarkup(kind: MemberKind, id: string, name: string): string {
  const safe = name.replace(/[[\]\n]/g, ' ').trim() || kind;
  return `@[${safe}](${kind}:${id})`;
}

/** Unique mentions in order of first appearance. */
export function parseMentions(body: string): Mention[] {
  const out: Mention[] = [];
  const seen = new Set<string>();
  for (const m of body.matchAll(MENTION_RE)) {
    const kind = m[2]!.toLowerCase() as MemberKind;
    const id = m[3]!.toLowerCase();
    const key = `${kind}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind, id });
  }
  return out;
}

/** Plain-text rendering: markup → `@Name` (for transcripts, notifications, previews). */
export function stripMentionMarkup(body: string): string {
  return body.replace(MENTION_RE, (_all, name: string) => `@${name}`);
}

/** Plain `@slug` tokens in a body (lower-cased, unique), ignoring markup and e-mail addresses. */
export function findPlainHandles(body: string): string[] {
  const withoutMarkup = body.replace(MENTION_RE, ' ').replace(/`[^`]*`/g, ' ');
  const out = new Set<string>();
  for (const m of withoutMarkup.matchAll(PLAIN_RE)) out.add(m[2]!.toLowerCase());
  return [...out];
}

/**
 * Rewrite plain `@slug` handles into markup for the given directory (slug → member). Unknown
 * handles are left untouched. Code spans are not rewritten.
 */
export function resolvePlainMentions(body: string, directory: ReadonlyMap<string, { kind: MemberKind; id: string; name: string }>): string {
  if (directory.size === 0) return body;
  // split on code spans/blocks so we never rewrite inside code
  const parts = body.split(/(```[\s\S]*?```|`[^`\n]*`)/g);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part;
      return part.replace(PLAIN_RE, (all, prefix: string, handle: string) => {
        const hit = directory.get(handle.toLowerCase());
        return hit ? `${prefix}${mentionMarkup(hit.kind, hit.id, hit.name)}` : all;
      });
    })
    .join('');
}

/** Short single-line preview for notifications. */
export function previewText(body: string, max = 140): string {
  const plain = stripMentionMarkup(body)
    .replace(/```[\s\S]*?```/g, '[code]')
    .replace(/[*_~`>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}
