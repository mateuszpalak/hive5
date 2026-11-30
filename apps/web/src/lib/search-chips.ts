import {
  CHAT_SEARCH_HAS,
  CHAT_SEARCH_IS,
  activeOperator,
  dateSuggestions,
  dateWindow,
  freeText,
  isDateOperator,
  parseChatSearch,
  parseHasValue,
  parseIsValue,
  parseSearchDate,
  type ChatSearchDateOperator,
  type ChatSearchHas,
  type ChatSearchIs,
  type ChatSearchOperator,
  type ChatSearchToken,
  type Id,
} from '@hive/contracts';
import { lazyRecord } from '@/lib/i18n';
import { libMessages } from './messages';

/**
 * Search operators as chips (message search dialog and ⌘K). The parser lives in
 * `@hive/contracts` (chat-search.ts); this file turns typed operators into chips resolved against
 * the directory and the channel list, builds autocomplete suggestions and the query string of
 * `GET /api/chat/search`. Plain data in, plain data out — shared by the shell and the chat module.
 */

export interface ChipDirectory {
  users: { id: Id; name: string; email: string; avatarUrl: string | null }[];
  agents: { id: Id; slug: string; name: string; avatar: string | null }[];
}

export interface ChipChannel {
  id: Id;
  name: string;
  kind: string;
  members?: { kind: string; id: Id }[];
  archivedAt?: string | null;
}

export interface ChipContext {
  me: Id;
  directory: ChipDirectory | undefined;
  channels: readonly ChipChannel[] | undefined;
  now?: Date;
}

export interface ChipAvatar {
  name: string;
  src: string | null;
  kind: 'user' | 'agent';
  slug?: string;
}

export type SearchChip =
  | { op: 'from'; ref: { kind: 'user' | 'agent'; id: Id }; label: string; avatar: ChipAvatar }
  | { op: 'in'; channelId: Id; label: string; channelKind: string; avatar?: ChipAvatar }
  | { op: 'has'; value: ChatSearchHas }
  | { op: 'is'; value: ChatSearchIs }
  | { op: ChatSearchDateOperator; value: string; label: string };

export const CHIP_PREFIX: Readonly<Record<ChatSearchOperator, string>> = lazyRecord(['from', 'in', 'has', 'is', 'before', 'after', 'on'], (op) => libMessages.t(`search.prefix.${op}`));

export function chipKey(c: SearchChip): string {
  switch (c.op) {
    case 'from':
      return `from:${c.ref.kind}:${c.ref.id}`;
    case 'in':
      return `in:${c.channelId}`;
    case 'has':
    case 'is':
      return `${c.op}:${c.value}`;
    default:
      return `${c.op}:${c.value.toLowerCase()}`;
  }
}

/** "Author" + "Ala Smoke", "Contains" + "link" … */
export function chipText(c: SearchChip): { prefix: string; value: string } {
  const prefix = CHIP_PREFIX[c.op];
  switch (c.op) {
    case 'has':
      return { prefix, value: libMessages.t(`search.has.${c.value}`) };
    case 'is':
      return { prefix, value: libMessages.t(`search.is.${c.value}`) };
    default:
      return { prefix, value: c.label };
  }
}

export function chipAriaLabel(c: SearchChip): string {
  const t = chipText(c);
  return `${t.prefix}: ${t.value}`;
}

/** The chip as operator text (copy / tooltip). */
export function chipSyntax(c: SearchChip): string {
  switch (c.op) {
    case 'from':
      return `from:@${handleOf(c.label)}`;
    case 'in':
      return isDirect(c.channelKind) ? `in:@${handleOf(c.label)}` : `in:#${c.label.replace(/^#/, '')}`;
    case 'has':
    case 'is':
      return `${c.op}:${c.value}`;
    default:
      return `${c.op}:${/\s/.test(c.value) ? `"${c.value}"` : c.value}`;
  }
}

export function addChip(chips: readonly SearchChip[], chip: SearchChip): SearchChip[] {
  const key = chipKey(chip);
  if (chips.some((c) => chipKey(c) === key)) return [...chips];
  // one date of each kind: a new `after:` replaces the old one
  const rest = isDateOperator(chip.op) ? chips.filter((c) => c.op !== chip.op) : chips;
  return [...rest, chip];
}

// ---------------------------------------------------------------------------------------------
// resolution
// ---------------------------------------------------------------------------------------------

const isDirect = (kind: string) => kind === 'dm' || kind === 'group_dm';

/** lowercase, no diacritics, letters/digits only — `Ala Smoke` ≈ `alasmoke` ≈ `ala.smoke` */
export function normalizeHandle(s: string): string {
  return s
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

const handleOf = (name: string) => normalizeHandle(name) || name;

interface Person {
  ref: { kind: 'user' | 'agent'; id: Id };
  name: string;
  hint: string;
  handles: string[];
  avatar: ChipAvatar;
}

function people(ctx: ChipContext): Person[] {
  const out: Person[] = [];
  for (const a of ctx.directory?.agents ?? []) {
    out.push({
      ref: { kind: 'agent', id: a.id },
      name: a.name,
      hint: `@${a.slug}`,
      handles: [normalizeHandle(a.slug), normalizeHandle(a.name)],
      avatar: { name: a.name, src: a.avatar, kind: 'agent', slug: a.slug },
    });
  }
  for (const u of ctx.directory?.users ?? []) {
    const local = u.email.split('@')[0] ?? '';
    const first = u.name.split(/\s+/)[0] ?? '';
    out.push({
      ref: { kind: 'user', id: u.id },
      name: u.id === ctx.me ? libMessages.t('search.meSuffix', { name: u.name }) : u.name,
      hint: u.email,
      handles: [normalizeHandle(u.name), normalizeHandle(local), normalizeHandle(first), ...(u.id === ctx.me ? ['ja', 'me'] : [])],
      avatar: { name: u.name, src: u.avatarUrl, kind: 'user' },
    });
  }
  // people first (the person searching, too), then agents
  return [...out.filter((p) => p.ref.kind === 'user'), ...out.filter((p) => p.ref.kind === 'agent')];
}

function matchPeople(ctx: ChipContext, value: string): { exact: Person[]; prefix: Person[] } {
  const v = normalizeHandle(value.replace(/^@/, ''));
  const all = people(ctx);
  if (!v) return { exact: [], prefix: all };
  return { exact: all.filter((p) => p.handles.includes(v)), prefix: all.filter((p) => p.handles.some((h) => h.startsWith(v)) || normalizeHandle(p.hint).includes(v)) };
}

interface Place {
  channel: ChipChannel;
  label: string;
  handles: string[];
  avatar?: ChipAvatar;
}

function places(ctx: ChipContext): Place[] {
  const ps = people(ctx);
  const out: Place[] = [];
  for (const c of ctx.channels ?? []) {
    if (!isDirect(c.kind)) {
      out.push({ channel: c, label: `#${c.name}`, handles: [normalizeHandle(c.name)] });
      continue;
    }
    const others = (c.members ?? []).filter((m) => !(m.kind === 'user' && m.id === ctx.me));
    const named = others.map((m) => ps.find((p) => p.ref.kind === m.kind && p.ref.id === m.id)).filter((p): p is Person => !!p);
    const label = named.length ? named.map((p) => p.avatar.name).join(', ') : libMessages.t('search.you');
    out.push({ channel: c, label, handles: named.flatMap((p) => p.handles).concat(normalizeHandle(label)), ...(named.length === 1 ? { avatar: named[0]!.avatar } : {}) });
  }
  return out;
}

function placeChip(p: Place): SearchChip {
  return { op: 'in', channelId: p.channel.id, label: p.label, channelKind: p.channel.kind, ...(p.avatar ? { avatar: p.avatar } : {}) };
}

function matchPlaces(ctx: ChipContext, value: string): { exact: Place[]; prefix: Place[] } {
  const dmOnly = value.startsWith('@');
  const channelOnly = value.startsWith('#');
  const v = normalizeHandle(value.replace(/^[@#]/, ''));
  const all = places(ctx).filter((p) => (dmOnly ? isDirect(p.channel.kind) : channelOnly ? !isDirect(p.channel.kind) : true) && !p.channel.archivedAt);
  if (!v) return { exact: [], prefix: all };
  // DMs: prefer the 1:1 conversation over group DMs that contain the person
  const exact = all.filter((p) => (isDirect(p.channel.kind) ? p.channel.kind === 'dm' && p.handles.includes(v) : p.handles[0] === v));
  return { exact, prefix: all.filter((p) => p.handles.some((h) => h.startsWith(v))) };
}

/** A typed operator as a chip, or null when its value does not resolve (yet). */
export function resolveToken(token: Pick<ChatSearchToken, 'op' | 'value'>, ctx: ChipContext): SearchChip | null {
  const { op, value } = token;
  if (op === 'has') {
    const v = parseHasValue(value);
    return v ? { op, value: v } : null;
  }
  if (op === 'is') {
    const v = parseIsValue(value);
    return v ? { op, value: v } : null;
  }
  if (isDateOperator(op)) {
    const r = parseSearchDate(value, ctx.now);
    return r ? { op, value, label: r.label } : null;
  }
  if (op === 'from') {
    const m = matchPeople(ctx, value);
    const hit = m.exact.length === 1 ? m.exact[0] : m.exact.length === 0 && m.prefix.length === 1 && value.replace(/^@/, '') ? m.prefix[0] : undefined;
    return hit ? { op, ref: hit.ref, label: hit.avatar.name, avatar: hit.avatar } : null;
  }
  const m = matchPlaces(ctx, value);
  const hit = m.exact.length === 1 ? m.exact[0] : m.exact.length === 0 && m.prefix.length === 1 && value.replace(/^[@#]/, '') ? m.prefix[0] : undefined;
  return hit ? placeChip(hit) : null;
}

/**
 * Moves every operator of `text` that resolves into chips; what does not resolve stays as typed
 * (shown as "unrecognized filter"). `keepActive` leaves the piece under the caret alone while typing.
 */
export function absorbOperators(
  text: string,
  chips: readonly SearchChip[],
  ctx: ChipContext,
  opts: { keepActive?: boolean } = {},
): { text: string; chips: SearchChip[]; unresolved: ChatSearchToken[] } {
  const parsed = parseChatSearch(text);
  const active = opts.keepActive ? activeOperator(text) : null;
  let next = [...chips];
  let out = '';
  let pos = 0;
  const unresolved: ChatSearchToken[] = [];
  for (const t of parsed.tokens) {
    if (active && t.start === active.start) continue;
    const chip = resolveToken(t, ctx);
    if (!chip) {
      unresolved.push(t);
      continue;
    }
    next = addChip(next, chip);
    out += text.slice(pos, t.start);
    pos = t.end;
  }
  out = (out + text.slice(pos)).replace(/[ \t]{2,}/g, ' ').trimStart();
  return { text: out, chips: next, unresolved };
}

// ---------------------------------------------------------------------------------------------
// autocomplete
// ---------------------------------------------------------------------------------------------

export type ChipSuggestion =
  | { type: 'chip'; key: string; chip: SearchChip; label: string; hint?: string; avatar?: ChipAvatar }
  | { type: 'operator'; key: string; op: ChatSearchOperator; insert: string; label: string; hint: string };

export interface OperatorHelp {
  op: ChatSearchOperator;
  insert: string;
  label: string;
  hint: string;
}

const { t: lt } = libMessages;
/** operator rows of the autocomplete; label and hint are translated when read */
export const OPERATOR_HELP: readonly OperatorHelp[] = [
  {
    op: 'from',
    insert: 'from:@',
    get label() {
      return lt('search.op.from.label');
    },
    get hint() {
      return lt('search.op.from.hint');
    },
  },
  {
    op: 'in',
    insert: 'in:#',
    get label() {
      return lt('search.op.in.label');
    },
    get hint() {
      return lt('search.op.in.hint');
    },
  },
  {
    op: 'has',
    insert: 'has:',
    label: 'has:link',
    get hint() {
      return lt('search.op.has.hint');
    },
  },
  {
    op: 'is',
    insert: 'is:',
    label: 'is:nieprzeczytane',
    get hint() {
      return lt('search.op.is.hint');
    },
  },
  {
    op: 'after',
    insert: 'after:',
    label: 'after:7d',
    get hint() {
      return lt('search.op.after.hint');
    },
  },
  {
    op: 'before',
    insert: 'before:',
    label: 'before:12.03',
    get hint() {
      return lt('search.op.before.hint');
    },
  },
  {
    op: 'on',
    insert: 'on:',
    get label() {
      return lt('search.op.on.example');
    },
    get hint() {
      return lt('search.op.on.hint');
    },
  },
];

/** Suggestions for the piece under the caret (`from:@al`, `has:`, or `fr` → operators). */
export function chipSuggestions(text: string, ctx: ChipContext, caret: number = text.length, limit = 8): { suggestions: ChipSuggestion[]; start: number; end: number } | null {
  const active = activeOperator(text, caret);
  if (!active) {
    const before = text.slice(0, caret);
    const start = before.search(/\S+$/);
    const word = start >= 0 ? before.slice(start).toLowerCase() : '';
    if (word.length < 2 || word.startsWith('-') || word.startsWith('"')) return null;
    const ops = OPERATOR_HELP.filter((o) => o.insert.startsWith(word) || o.op.startsWith(word));
    if (!ops.length) return null;
    return { suggestions: ops.map((o) => ({ type: 'operator', key: `op:${o.op}`, ...o })), start, end: caret };
  }
  const { op, value, start, end } = active;
  const out: ChipSuggestion[] = [];
  if (op === 'from') {
    const m = matchPeople(ctx, value);
    for (const p of [...m.exact, ...m.prefix.filter((x) => !m.exact.includes(x))]) {
      out.push({
        type: 'chip',
        key: `from:${p.ref.kind}:${p.ref.id}`,
        chip: { op, ref: p.ref, label: p.avatar.name, avatar: p.avatar },
        label: p.name,
        hint: p.ref.kind === 'agent' ? lt('search.agentHint', { hint: p.hint }) : p.hint,
        avatar: p.avatar,
      });
    }
  } else if (op === 'in') {
    const m = matchPlaces(ctx, value);
    for (const p of [...m.exact, ...m.prefix.filter((x) => !m.exact.includes(x))]) {
      const chip = placeChip(p);
      out.push({ type: 'chip', key: chipKey(chip), chip, label: p.label, hint: isDirect(p.channel.kind) ? lt('search.dm') : lt('search.channel'), ...(p.avatar ? { avatar: p.avatar } : {}) });
    }
  } else if (op === 'has') {
    const v = value.toLowerCase();
    for (const h of CHAT_SEARCH_HAS)
      if (!v || h.startsWith(v) || parseHasValue(v) === h) out.push({ type: 'chip', key: `has:${h}`, chip: { op, value: h }, label: `has:${h}`, hint: lt(`search.hasMessages.${h}`) });
  } else if (op === 'is') {
    const v = value.toLowerCase();
    for (const i of CHAT_SEARCH_IS)
      if (!v || i.startsWith(v) || normalizeHandle(i).startsWith(normalizeHandle(v)) || parseIsValue(v) === i)
        out.push({ type: 'chip', key: `is:${i}`, chip: { op, value: i }, label: `is:${i}`, hint: lt(`search.onlyIs.${i}`) });
  } else {
    for (const d of dateSuggestions(value, ctx.now))
      out.push({ type: 'chip', key: `${op}:${d.value}`, chip: { op, value: d.value, label: d.label }, label: `${op}:${d.value}`, hint: `${CHIP_PREFIX[op].toLowerCase()} ${d.label}` });
  }
  return { suggestions: out.slice(0, limit), start, end };
}

/** Text after picking a suggestion: the active piece is replaced (an operator stub, or removed for a chip). */
export function applySuggestion(text: string, s: ChipSuggestion, range: { start: number; end: number }): string {
  const insert = s.type === 'operator' ? s.insert : '';
  const after = text.slice(range.end).replace(/^\s+/, '');
  const head = text.slice(0, range.start);
  return s.type === 'operator' ? `${head}${insert}${after ? ` ${after}` : ''}` : `${head}${after}`.replace(/\s{2,}/g, ' ');
}

// ---------------------------------------------------------------------------------------------
// query string
// ---------------------------------------------------------------------------------------------

export interface ChatSearchQuery {
  q: string;
  from?: string;
  in?: string;
  has?: string;
  is?: string;
  after?: string;
  before?: string;
}

/**
 * Chips + free text → query of `GET /api/chat/search`. Unresolved operators are dropped (they are
 * shown in the UI), so the server never filters by something the person cannot see.
 */
export function chatSearchQuery(text: string, chips: readonly SearchChip[], now: Date = new Date()): ChatSearchQuery {
  const parsed = parseChatSearch(text);
  const q: ChatSearchQuery = { q: freeText(parsed) };
  const from = chips.flatMap((c) => (c.op === 'from' ? [`${c.ref.kind}:${c.ref.id}`] : []));
  const where = chips.flatMap((c) => (c.op === 'in' ? [c.channelId] : []));
  const has = chips.flatMap((c) => (c.op === 'has' ? [c.value] : []));
  const is = chips.flatMap((c) => (c.op === 'is' ? [c.value] : []));
  if (from.length) q.from = from.join(',');
  if (where.length) q.in = where.join(',');
  if (has.length) q.has = has.join(',');
  if (is.length) q.is = is.join(',');
  const dates = chips.flatMap((c) => {
    if (!isDateOperator(c.op)) return [];
    const range = parseSearchDate((c as { value: string }).value, now);
    return range ? [{ op: c.op, range }] : [];
  });
  const w = dateWindow(dates);
  if (w.after) q.after = w.after.toISOString();
  if (w.before) q.before = w.before.toISOString();
  return q;
}

export function hasSearchInput(q: ChatSearchQuery): boolean {
  return !!(q.q.trim() || q.from || q.in || q.has || q.is || q.after || q.before);
}
