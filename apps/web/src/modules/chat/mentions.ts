import type { ShownStatus } from '@/ui';
import type { Mention } from '@hive/contracts';
import { compareText, lazyRecord } from '@/shell';
import { chatMessages } from './messages';

export const MENTION_RE = /@\[([^\]\n]{1,120})\]\((user|agent):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/gi;

export interface PickedMention extends Mention {
  name: string;
}

export function mentionMarkup(m: PickedMention): string {
  const safe = m.name.replace(/[[\]\n]/g, ' ').trim() || m.kind;
  return `@[${safe}](${m.kind}:${m.id})`;
}

export function fromMarkup(body: string): { text: string; mentions: PickedMention[] } {
  const mentions: PickedMention[] = [];
  const text = body.replace(MENTION_RE, (_all, name: string, kind: string, id: string) => {
    if (!mentions.some((m) => m.id === id && m.kind === kind)) mentions.push({ kind: kind as Mention['kind'], id, name });
    return `@${name}`;
  });
  return { text, mentions };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function toMarkup(text: string, picked: PickedMention[]): string {
  const sorted = [...picked].sort((a, b) => b.name.length - a.name.length);
  if (!sorted.length) return text;
  const re = new RegExp(`@(${sorted.map((m) => escapeRe(m.name)).join('|')})(?![\\p{L}\\p{N}_])`, 'gu');
  return text.replace(re, (all, name: string) => {
    const m = sorted.find((x) => x.name === name);
    return m ? mentionMarkup(m) : all;
  });
}

export function stripMarkup(body: string): string {
  return body.replace(MENTION_RE, (_all, name: string) => `@${name}`);
}

export function markupToMarkdownLinks(body: string): string {
  return body.replace(MENTION_RE, (_all, name: string, kind: string, id: string) => `[@${name.replace(/[[\]]/g, '')}](mention:${kind}:${id})`);
}

export function activeMentionQuery(text: string, caret: number): { query: string; start: number } | null {
  const before = text.slice(0, caret);
  const m = /(^|[\s(])@([\p{L}\p{N}._-]{0,40})$/u.exec(before);
  if (!m) return null;
  return { query: m[2]!, start: before.length - m[2]!.length - 1 };
}

export function fold(s: string): string {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').toLowerCase();
}

export interface MentionCandidate {
  kind: 'user' | 'agent' | 'remote';
  id: string;
  name: string;
  hint: string;
  avatar: string | null;
  status?: ShownStatus | null;
}

const KIND_ORDER: Record<MentionCandidate['kind'], number> = { user: 0, agent: 1, remote: 2 };
export const MENTION_GROUP_LABEL = lazyRecord(['user', 'agent', 'remote'] as const satisfies readonly MentionCandidate['kind'][], (k) => chatMessages.t(`mention.${k}`));

const byGroup = (a: MentionCandidate, b: MentionCandidate) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || compareText(a.name, b.name);

export function filterCandidates(all: MentionCandidate[], query: string, limit = 8): MentionCandidate[] {
  const q = fold(query.trim());
  if (!q) {
    const people = all.filter((c) => c.kind === 'user').sort(byGroup);
    const others = all.filter((c) => c.kind !== 'user').sort(byGroup);
    const takePeople = Math.min(people.length, Math.max(Math.ceil(limit / 2), limit - others.length));
    return [...people.slice(0, takePeople), ...others.slice(0, limit - takePeople)];
  }
  const scored: { c: MentionCandidate; score: number }[] = [];
  for (const c of all) {
    const name = fold(c.name);
    const hint = fold(c.hint);
    let score = -1;
    if (name.startsWith(q) || hint.startsWith(q)) score = 3;
    else if (name.split(/\s+/).some((w) => w.startsWith(q))) score = 2;
    else if (name.includes(q) || hint.includes(q)) score = 1;
    if (score > 0) scored.push({ c, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || byGroup(a.c, b.c))
    .slice(0, limit)
    .map((s) => s.c)
    .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}

export function insertMention(text: string, caret: number, candidate: { name: string; kind?: MentionCandidate['kind']; hint?: string }): { text: string; caret: number } | null {
  const active = activeMentionQuery(text, caret);
  if (!active) return null;
  const insert = candidate.kind === 'remote' && candidate.hint ? `@${candidate.hint} ` : `@${candidate.name} `;
  const next = text.slice(0, active.start) + insert + text.slice(caret).replace(/^ /, '');
  return { text: next, caret: active.start + insert.length };
}
