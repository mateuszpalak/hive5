import type { Mention, MemberKind } from '@hive/contracts';

export const MENTION_RE = /@\[([^\]\n]{1,120})\]\((user|agent):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/gi;

const PLAIN_RE = /(^|[^\w@[\]])@([a-z0-9][a-z0-9._-]{0,62}[a-z0-9]|[a-z0-9])(?![\w-]*\]\()/gi;

export function mentionMarkup(kind: MemberKind, id: string, name: string): string {
  const safe = name.replace(/[[\]\n]/g, ' ').trim() || kind;
  return `@[${safe}](${kind}:${id})`;
}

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

export function stripMentionMarkup(body: string): string {
  return body.replace(MENTION_RE, (_all, name: string) => `@${name}`);
}

export function findPlainHandles(body: string): string[] {
  const withoutMarkup = body.replace(MENTION_RE, ' ').replace(/`[^`]*`/g, ' ');
  const out = new Set<string>();
  for (const m of withoutMarkup.matchAll(PLAIN_RE)) out.add(m[2]!.toLowerCase());
  return [...out];
}

export function resolvePlainMentions(body: string, directory: ReadonlyMap<string, { kind: MemberKind; id: string; name: string }>): string {
  if (directory.size === 0) return body;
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

export function previewText(body: string, max = 140): string {
  const plain = stripMentionMarkup(body)
    .replace(/```[\s\S]*?```/g, '[code]')
    .replace(/[*_~`>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}
