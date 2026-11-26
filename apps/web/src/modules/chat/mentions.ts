import type { Mention } from '@hive/contracts';

/**
 * Mention markup shared with the server (apps/server/src/modules/chat/mentions.ts):
 *   @[Ala Kowalska](user:<uuid>)   @[Code Reviewer](agent:<uuid>)
 * The composer shows plain "@Ala Kowalska" and converts back to markup on send.
 */
export const MENTION_RE = /@\[([^\]\n]{1,120})\]\((user|agent):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/gi;

export interface PickedMention extends Mention {
  name: string;
}

export function mentionMarkup(m: PickedMention): string {
  const safe = m.name.replace(/[[\]\n]/g, ' ').trim() || m.kind;
  return `@[${safe}](${m.kind}:${m.id})`;
}

/** Markup → editable text + the mentions it contained (for editing a message). */
export function fromMarkup(body: string): { text: string; mentions: PickedMention[] } {
  const mentions: PickedMention[] = [];
  const text = body.replace(MENTION_RE, (_all, name: string, kind: string, id: string) => {
    if (!mentions.some((m) => m.id === id && m.kind === kind)) mentions.push({ kind: kind as Mention['kind'], id, name });
    return `@${name}`;
  });
  return { text, mentions };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Editable text → markup. Every "@Name" of a picked mention (whole word) is replaced; longer names
 * first so "@Ala Kowalska" wins over "@Ala". Mentions whose text was deleted are dropped.
 */
export function toMarkup(text: string, picked: PickedMention[]): string {
  const sorted = [...picked].sort((a, b) => b.name.length - a.name.length);
  if (!sorted.length) return text;
  const re = new RegExp(`@(${sorted.map((m) => escapeRe(m.name)).join('|')})(?![\\p{L}\\p{N}_])`, 'gu');
  return text.replace(re, (all, name: string) => {
    const m = sorted.find((x) => x.name === name);
    return m ? mentionMarkup(m) : all;
  });
}

/** Markup → "@Name" (previews, search snippets, notifications). */
export function stripMarkup(body: string): string {
  return body.replace(MENTION_RE, (_all, name: string) => `@${name}`);
}

/** Markup → markdown links with a custom `mention:` scheme rendered as pills by MessageBody. */
export function markupToMarkdownLinks(body: string): string {
  return body.replace(MENTION_RE, (_all, name: string, kind: string, id: string) => `[@${name.replace(/[[\]]/g, '')}](mention:${kind}:${id})`);
}

/**
 * The "@query" being typed right before the caret, or null.
 * Returns the start index of "@" so the caller can replace it.
 */
export function activeMentionQuery(text: string, caret: number): { query: string; start: number } | null {
  const before = text.slice(0, caret);
  const m = /(^|[\s(])@([\p{L}\p{N}._-]{0,40})$/u.exec(before);
  if (!m) return null;
  return { query: m[2]!, start: before.length - m[2]!.length - 1 };
}

export function fold(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .toLowerCase();
}

export interface MentionCandidate {
  /** 'remote' = remote A2A agent: inserted as plain `@slug` (the a2a module answers in the thread) */
  kind: 'user' | 'agent' | 'remote';
  id: string;
  name: string;
  /** agent slug or e-mail */
  hint: string;
  avatar: string | null;
}

const KIND_ORDER: Record<MentionCandidate['kind'], number> = { agent: 0, remote: 1, user: 2 };

/** Rank candidates: name/hint prefix > word prefix > substring. */
export function filterCandidates(all: MentionCandidate[], query: string, limit = 8): MentionCandidate[] {
  const q = fold(query.trim());
  if (!q) return all.slice(0, limit);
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
    .sort((a, b) => b.score - a.score || (a.c.kind === b.c.kind ? a.c.name.localeCompare(b.c.name, 'pl') : KIND_ORDER[a.c.kind] - KIND_ORDER[b.c.kind]))
    .slice(0, limit)
    .map((s) => s.c);
}

/** Insert a picked mention in place of the active "@query". */
export function insertMention(text: string, caret: number, candidate: { name: string; kind?: MentionCandidate['kind']; hint?: string }): { text: string; caret: number } | null {
  const active = activeMentionQuery(text, caret);
  if (!active) return null;
  const insert = candidate.kind === 'remote' && candidate.hint ? `@${candidate.hint} ` : `@${candidate.name} `;
  const next = text.slice(0, active.start) + insert + text.slice(caret).replace(/^ /, '');
  return { text: next, caret: active.start + insert.length };
}
