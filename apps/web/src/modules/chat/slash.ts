import type { ReactNode } from 'react';
import { lazyRecord } from '@/shell';
import type { PickedMention } from './mentions';
import { chatMessages } from './messages';

/**
 * "/" commands of the composer: actions that open an existing dialog (task, handoff, reminder …)
 * and skills of the agents in the conversation, which insert a request the agent understands.
 */
export interface SlashCommand {
  /** what is typed after the slash (`zadanie`) */
  name: string;
  /** extra spellings that match (`zlec` for `zleć`, "hand off") */
  aliases?: string[];
  title: string;
  description: string;
  group: 'actions' | 'skills';
  icon?: ReactNode;
  /** run right after picking it (no text needed) */
  instant?: boolean;
  /** action: gets the text after the command; return false to keep the composer text */
  run?: (input: { text: string; body: string; mentions: PickedMention[] }) => void | boolean | Promise<void | boolean>;
  /** skill: replaces the command with this text (and adds the mention, e.g. of the agent) */
  insert?: { text: string; mention?: PickedMention };
}

export const SLASH_GROUP_LABEL = lazyRecord(['actions', 'skills'] as const satisfies readonly SlashCommand['group'][], (g) => chatMessages.t(`slash.${g}`));

/** lowercase without Polish diacritics (`zleć` → `zlec`) */
export function fold(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l');
}

/** The command being typed: the text starts with `/` and the caret is still in the first word. */
export function activeSlashQuery(text: string, caret: number): string | null {
  const m = /^\/([^\s/]*)$/.exec(text.slice(0, caret));
  if (!m) return null;
  // the rest of the first word must not continue past the caret with another slash (paths)
  return /^[^\s]*\//.test(text.slice(caret)) ? null : m[1]!;
}

/**
 * Fuzzy score of `query` in `target` (both folded): prefix > word start > substring > subsequence.
 * null = no match.
 */
export function fuzzyScore(query: string, target: string): number | null {
  const q = fold(query);
  const t = fold(target);
  if (!q) return 0;
  if (t.startsWith(q)) return 1000 - t.length;
  const idx = t.indexOf(q);
  if (idx > 0) return (/[\s:_-]/.test(t[idx - 1]!) ? 700 : 500) - idx;
  let ti = 0;
  let gaps = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return null;
    gaps += found - ti;
    ti = found + 1;
  }
  return 200 - gaps;
}

/** Commands matching the query, best first (actions before skills on a tie). */
export function filterCommands(commands: SlashCommand[], query: string): SlashCommand[] {
  const scored: { c: SlashCommand; s: number; i: number }[] = [];
  commands.forEach((c, i) => {
    const s = Math.max(...[c.name, ...(c.aliases ?? [])].map((n) => fuzzyScore(query, n) ?? -Infinity), (fuzzyScore(query, c.title) ?? -Infinity) - 300);
    if (s > -Infinity) scored.push({ c, s, i });
  });
  if (!query) return scored.sort((a, b) => groupRank(a.c) - groupRank(b.c) || a.i - b.i).map((x) => x.c);
  return scored.sort((a, b) => b.s - a.s || groupRank(a.c) - groupRank(b.c) || a.i - b.i).map((x) => x.c);
}

const groupRank = (c: SlashCommand) => (c.group === 'actions' ? 0 : 1);

/** `/zadanie Zrobić raport` (/task Write the report) → the command and the text after it (only known action commands). */
export function parseSlash(text: string, commands: SlashCommand[]): { command: SlashCommand; rest: string } | null {
  const m = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return null;
  const typed = fold(m[1]!);
  const command = commands.find((c) => c.run && [c.name, ...(c.aliases ?? [])].some((n) => fold(n) === typed));
  return command ? { command, rest: (m[2] ?? '').trim() } : null;
}
