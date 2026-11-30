import { z } from 'zod';

/**
 * Search operators of the chat message search (dialog "Search messages" and the message
 * results of ⌘K). The text a person types is split into operator tokens and free text:
 *
 *   from:@ala in:#ogólny has:link before:wczoraj "baza danych" -test
 *
 * - `from:@osoba|@agent` author, `in:#kanał` / `in:@osoba` (DM) conversation — resolved to ids by
 *   the client (chips); the server only accepts ids for them
 * - `has:link|plik|obraz|wzmianka|zadanie`, `is:nieprzeczytane|wątek`
 * - `before:` / `after:` / `on:` with a Polish date: `12.03.2026`, `12.03`, `2026-03-12`,
 *   `12-marca`, `marzec`, `03.2026`, `2026`, or relative `dziś`, `wczoraj`, `przedwczoraj`,
 *   `7d`, `2t` (weeks), `3m` (months), `1r` (years)
 * - free text: words (prefix match), `"quoted phrases"` and `-exclusions`
 *
 * The operator values, aliases and labels are Polish search syntax on purpose; English aliases
 * are accepted as well.
 */

export const CHAT_SEARCH_OPERATORS = ['from', 'in', 'has', 'is', 'before', 'after', 'on'] as const;
export type ChatSearchOperator = (typeof CHAT_SEARCH_OPERATORS)[number];

export const CHAT_SEARCH_HAS = ['link', 'plik', 'obraz', 'wzmianka', 'zadanie'] as const;
export type ChatSearchHas = (typeof CHAT_SEARCH_HAS)[number];

export const CHAT_SEARCH_IS = ['nieprzeczytane', 'wątek'] as const;
export type ChatSearchIs = (typeof CHAT_SEARCH_IS)[number];

export type ChatSearchDateOperator = 'before' | 'after' | 'on';

/** Polish (and English) spellings accepted in front of the colon. */
const OPERATOR_ALIASES: Record<string, ChatSearchOperator> = {
  from: 'from',
  autor: 'from',
  in: 'in',
  kanał: 'in',
  kanal: 'in',
  has: 'has',
  ma: 'has',
  is: 'is',
  jest: 'is',
  before: 'before',
  przed: 'before',
  after: 'after',
  po: 'after',
  od: 'after',
  on: 'on',
  dnia: 'on',
};

const HAS_ALIASES: Record<string, ChatSearchHas> = {
  link: 'link',
  linki: 'link',
  url: 'link',
  plik: 'plik',
  pliki: 'plik',
  file: 'plik',
  załącznik: 'plik',
  zalacznik: 'plik',
  obraz: 'obraz',
  obrazy: 'obraz',
  obrazek: 'obraz',
  zdjęcie: 'obraz',
  zdjecie: 'obraz',
  image: 'obraz',
  wzmianka: 'wzmianka',
  wzmianki: 'wzmianka',
  mention: 'wzmianka',
  zadanie: 'zadanie',
  zadania: 'zadanie',
  task: 'zadanie',
};

const IS_ALIASES: Record<string, ChatSearchIs> = {
  nieprzeczytane: 'nieprzeczytane',
  nieprzeczytana: 'nieprzeczytane',
  unread: 'nieprzeczytane',
  wątek: 'wątek',
  watek: 'wątek',
  wątki: 'wątek',
  watki: 'wątek',
  thread: 'wątek',
};

export const CHAT_SEARCH_HAS_LABEL: Record<ChatSearchHas, string> = {
  link: 'z linkiem',
  plik: 'z plikiem',
  obraz: 'z obrazem',
  wzmianka: 'ze wzmianką',
  zadanie: 'z zadaniem',
};

export const CHAT_SEARCH_IS_LABEL: Record<ChatSearchIs, string> = {
  nieprzeczytane: 'nieprzeczytane',
  wątek: 'w wątkach',
};

export const CHAT_SEARCH_DATE_LABEL: Record<ChatSearchDateOperator, string> = {
  before: 'przed',
  after: 'od',
  on: 'dnia',
};

export function operatorFromAlias(word: string): ChatSearchOperator | null {
  return OPERATOR_ALIASES[word.toLowerCase()] ?? null;
}

export function parseHasValue(value: string): ChatSearchHas | null {
  return HAS_ALIASES[value.toLowerCase()] ?? null;
}

export function parseIsValue(value: string): ChatSearchIs | null {
  return IS_ALIASES[value.toLowerCase()] ?? null;
}

export function isDateOperator(op: ChatSearchOperator): op is ChatSearchDateOperator {
  return op === 'before' || op === 'after' || op === 'on';
}

// ---------------------------------------------------------------------------------------------
// tokenizer
// ---------------------------------------------------------------------------------------------

export interface ChatSearchToken {
  op: ChatSearchOperator;
  /** value after the colon, quotes removed (may be '' while typing) */
  value: string;
  /** the token as typed */
  raw: string;
  start: number;
  end: number;
}

export interface ParsedChatSearch {
  tokens: ChatSearchToken[];
  /** plain words (prefix-matched) */
  terms: string[];
  /** "quoted phrases" */
  phrases: string[];
  /** -excluded words or "-phrases" */
  excludes: string[];
}

interface RawPiece {
  text: string;
  start: number;
  end: number;
}

/** Splits on whitespace; a double-quoted run (also after `op:` or `-`) stays one piece. */
function pieces(input: string): RawPiece[] {
  const out: RawPiece[] = [];
  let i = 0;
  while (i < input.length) {
    while (i < input.length && /\s/.test(input[i]!)) i++;
    if (i >= input.length) break;
    const start = i;
    let quoted = false;
    while (i < input.length && (quoted || !/\s/.test(input[i]!))) {
      if (input[i] === '"') quoted = !quoted;
      i++;
    }
    out.push({ text: input.slice(start, i), start, end: i });
  }
  return out;
}

const unquote = (s: string) => s.replace(/^"/, '').replace(/"$/, '').trim();

/** `op:value` → token, or null when the piece is not an operator. */
export function parseOperatorPiece(text: string): { op: ChatSearchOperator; value: string } | null {
  const m = /^([\p{L}]+):(.*)$/u.exec(text);
  if (!m) return null;
  const op = operatorFromAlias(m[1]!);
  if (!op) return null;
  return { op, value: unquote(m[2]!) };
}

export function parseChatSearch(input: string): ParsedChatSearch {
  const parsed: ParsedChatSearch = { tokens: [], terms: [], phrases: [], excludes: [] };
  for (const p of pieces(input.slice(0, 1000))) {
    const op = parseOperatorPiece(p.text);
    if (op) {
      parsed.tokens.push({ ...op, raw: p.text, start: p.start, end: p.end });
      continue;
    }
    if (p.text.startsWith('-') && p.text.length > 1) {
      const v = unquote(p.text.slice(1));
      if (v) parsed.excludes.push(v);
    } else if (p.text.startsWith('"')) {
      const v = unquote(p.text);
      if (v) parsed.phrases.push(v);
    } else {
      parsed.terms.push(p.text.replace(/"/g, ''));
    }
  }
  parsed.terms = parsed.terms.filter(Boolean);
  return parsed;
}

/** Free text back as a string (what the full-text query is built from). */
export function freeText(p: Pick<ParsedChatSearch, 'terms' | 'phrases' | 'excludes'>): string {
  return [...p.terms, ...p.phrases.map((x) => `"${x}"`), ...p.excludes.map((x) => (/\s/.test(x) ? `-"${x}"` : `-${x}`))].join(' ');
}

/**
 * The piece under the caret when it is an operator being typed (`from:@al`, `has:`), for the
 * autocomplete. `partialOp` is set for a bare word that could still become an operator (`fr`).
 */
export function activeOperator(input: string, caret: number = input.length): { op: ChatSearchOperator; value: string; start: number; end: number } | null {
  const before = input.slice(0, caret);
  const start = Math.max(before.lastIndexOf(' '), before.lastIndexOf('\t'), before.lastIndexOf('\n')) + 1;
  const text = input.slice(start, caret);
  const parsed = parseOperatorPiece(text.replace(/"$/, ''));
  if (!parsed) return null;
  return { ...parsed, value: text.slice(text.indexOf(':') + 1).replace(/^"/, ''), start, end: caret };
}

// ---------------------------------------------------------------------------------------------
// dates
// ---------------------------------------------------------------------------------------------

/** A local calendar range `[from, to)` that a date value stands for. */
export interface SearchDateRange {
  from: Date;
  to: Date;
  /** human label, e.g. „wczoraj”, „7 dni temu”, „12 mar 2026”, „marzec 2026” */
  label: string;
}

const MONTHS: string[][] = [
  ['styczeń', 'styczen', 'stycznia', 'sty', 'jan'],
  ['luty', 'lutego', 'lut', 'feb'],
  ['marzec', 'marca', 'mar'],
  ['kwiecień', 'kwiecien', 'kwietnia', 'kwi', 'apr'],
  ['maj', 'maja', 'may'],
  ['czerwiec', 'czerwca', 'cze', 'jun'],
  ['lipiec', 'lipca', 'lip', 'jul'],
  ['sierpień', 'sierpien', 'sierpnia', 'sie', 'aug'],
  ['wrzesień', 'wrzesien', 'września', 'wrzesnia', 'wrz', 'sep'],
  ['październik', 'pazdziernik', 'października', 'pazdziernika', 'paź', 'paz', 'oct'],
  ['listopad', 'listopada', 'lis', 'nov'],
  ['grudzień', 'grudzien', 'grudnia', 'gru', 'dec'],
];
export const MONTH_NAMES = ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień'];
const MONTH_SHORT = ['sty', 'lut', 'mar', 'kwi', 'maj', 'cze', 'lip', 'sie', 'wrz', 'paź', 'lis', 'gru'];

function monthIndex(word: string): number {
  const w = word.toLowerCase().replace(/\.$/, '');
  return MONTHS.findIndex((names) => names.includes(w));
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

function validDay(y: number, m: number, d: number): Date | null {
  if (m < 0 || m > 11 || d < 1 || d > 31 || y < 1970 || y > 2999) return null;
  const date = new Date(y, m, d);
  return date.getMonth() === m ? date : null;
}

const dayLabel = (d: Date) => `${d.getDate()} ${MONTH_SHORT[d.getMonth()]} ${d.getFullYear()}`;
const day = (d: Date, label = dayLabel(d)): SearchDateRange => ({ from: d, to: addDays(d, 1), label });
const month = (y: number, m: number): SearchDateRange => ({ from: new Date(y, m, 1), to: new Date(y, m + 1, 1), label: `${MONTH_NAMES[m]} ${y}` });

const UNIT_LABEL: Record<string, [string, string, string]> = {
  d: ['dzień', 'dni', 'dni'],
  t: ['tydzień', 'tygodnie', 'tygodni'],
  m: ['miesiąc', 'miesiące', 'miesięcy'],
  r: ['rok', 'lata', 'lat'],
};

function plural(n: number, forms: [string, string, string]): string {
  if (n === 1) return forms[0];
  const t = n % 10;
  const h = n % 100;
  return t >= 2 && t <= 4 && (h < 12 || h > 14) ? forms[1] : forms[2];
}

/**
 * A date value of `before:` / `after:` / `on:` as a local range, or null when it is not a date.
 * Relative values (`7d`) stand for the day that many units ago.
 */
export function parseSearchDate(value: string, now: Date = new Date()): SearchDateRange | null {
  const v = value.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!v) return null;
  const today = startOfDay(now);
  if (v === 'dziś' || v === 'dzis' || v === 'dzisiaj' || v === 'today') return day(today, 'dziś');
  if (v === 'wczoraj' || v === 'yesterday') return day(addDays(today, -1), 'wczoraj');
  if (v === 'przedwczoraj') return day(addDays(today, -2), 'przedwczoraj');

  let m = /^(\d{1,3}) ?(d|dni|dzień|dzien|t|tyg|w|m|mies|r|y|lat)$/.exec(v);
  if (m) {
    const n = Number(m[1]);
    const unit = ({ d: 'd', dni: 'd', dzień: 'd', dzien: 'd', t: 't', tyg: 't', w: 't', m: 'm', mies: 'm', r: 'r', y: 'r', lat: 'r' } as const)[m[2] as 'd'];
    const d =
      unit === 'd'
        ? addDays(today, -n)
        : unit === 't'
          ? addDays(today, -7 * n)
          : unit === 'm'
            ? new Date(today.getFullYear(), today.getMonth() - n, today.getDate())
            : new Date(today.getFullYear() - n, today.getMonth(), today.getDate());
    return day(d, `${n} ${plural(n, UNIT_LABEL[unit]!)} temu`);
  }
  // 2026-03-12
  m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v);
  if (m) {
    const d = validDay(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return d ? day(d) : null;
  }
  // 12.03.2026, 12/03/2026, 12-03-2026, 12.03.26
  m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/.exec(v);
  if (m) {
    const y = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const d = validDay(y, Number(m[2]) - 1, Number(m[1]));
    return d ? day(d) : null;
  }
  // 12.03 (this year)
  m = /^(\d{1,2})[./](\d{1,2})$/.exec(v);
  if (m) {
    const d = validDay(today.getFullYear(), Number(m[2]) - 1, Number(m[1]));
    return d ? day(d) : null;
  }
  // 2026-03, 03.2026
  m = /^(\d{4})-(\d{1,2})$/.exec(v) ?? null;
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) return month(Number(m[1]), Number(m[2]) - 1);
  m = /^(\d{1,2})[./](\d{4})$/.exec(v);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 12) return month(Number(m[2]), Number(m[1]) - 1);
  // 2026
  m = /^(\d{4})$/.exec(v);
  if (m) {
    const y = Number(m[1]);
    if (y < 1970 || y > 2999) return null;
    return { from: new Date(y, 0, 1), to: new Date(y + 1, 0, 1), label: String(y) };
  }
  // 12 marca [2026], 12-marca-2026, 12.mar
  m = /^(\d{1,2})[ .-]?([\p{L}]+)\.?(?:[ .-](\d{4}))?$/u.exec(v);
  if (m) {
    const mi = monthIndex(m[2]!);
    if (mi < 0) return null;
    const d = validDay(m[3] ? Number(m[3]) : today.getFullYear(), mi, Number(m[1]));
    return d ? day(d) : null;
  }
  // marzec [2026], marca-2026
  m = /^([\p{L}]+)(?:[ .-](\d{4}))?$/u.exec(v);
  if (m) {
    const mi = monthIndex(m[1]!);
    if (mi < 0) return null;
    // a bare month name means the last such month (not one in the future)
    let y = m[2] ? Number(m[2]) : today.getFullYear();
    if (!m[2] && mi > today.getMonth()) y -= 1;
    return month(y, mi);
  }
  return null;
}

/** Suggestions for the date autocomplete (value to insert + label). */
export function dateSuggestions(partial: string, now: Date = new Date()): { value: string; label: string }[] {
  const base = ['dziś', 'wczoraj', '7d', '30d', '3m'];
  const p = partial.trim().toLowerCase();
  const out: { value: string; label: string }[] = [];
  const push = (value: string) => {
    const r = parseSearchDate(value, now);
    if (r && !out.some((o) => o.value === value)) out.push({ value, label: r.label });
  };
  if (p) push(p);
  for (const b of base) if (!p || b.startsWith(p)) push(b);
  if (p && !out.length) for (const name of MONTH_NAMES) if (name.startsWith(p)) push(name);
  return out.slice(0, 6);
}

/**
 * Combines date filters into one `[after, before)` window: `after:` = from the start of its range,
 * `before:` = until the start of its range, `on:` = within its range.
 */
export function dateWindow(filters: { op: ChatSearchDateOperator; range: SearchDateRange }[]): { after: Date | null; before: Date | null } {
  let after: Date | null = null;
  let before: Date | null = null;
  const later = (a: Date | null, b: Date) => (!a || b > a ? b : a);
  const earlier = (a: Date | null, b: Date) => (!a || b < a ? b : a);
  for (const f of filters) {
    if (f.op === 'after') after = later(after, f.range.from);
    else if (f.op === 'before') before = earlier(before, f.range.from);
    else {
      after = later(after, f.range.from);
      before = earlier(before, f.range.to);
    }
  }
  return { after, before };
}

// ---------------------------------------------------------------------------------------------
// API: GET /api/chat/search
// ---------------------------------------------------------------------------------------------

const csv = <T>(item: z.ZodType<T, string>, max: number) =>
  z
    .string()
    .max(2000)
    .transform((s) =>
      s
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
    )
    .pipe(z.array(item).max(max));

const UUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

/**
 * Query string of `GET /api/chat/search`. `q` is free text; operators typed into it are applied
 * too (`has:`, `is:` and dates — dates relative to the server clock), `from:` / `in:` only as ids
 * (`from=user:<id>,agent:<id>`, `in=<channel id>,…`). Lists are comma-separated; several authors
 * or channels widen the search (OR), several `has` / `is` narrow it (AND).
 */
export const chatSearchParamsSchema = z.object({
  q: z.string().max(300).default(''),
  /** legacy: one channel (same as `in=<id>`) */
  channelId: UUID.optional(),
  in: csv(UUID, 20).optional(),
  from: csv(z.string().regex(/^(user|agent):[0-9a-f-]{36}$/i), 20).optional(),
  has: csv(z.enum(CHAT_SEARCH_HAS), CHAT_SEARCH_HAS.length).optional(),
  is: csv(z.enum(CHAT_SEARCH_IS), CHAT_SEARCH_IS.length).optional(),
  after: z.string().datetime({ offset: true }).optional(),
  before: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type ChatSearchParams = z.infer<typeof chatSearchParamsSchema>;

/** What the server search applies after merging params and operators typed into `q`. */
export interface ChatSearchFilters {
  terms: string[];
  phrases: string[];
  excludes: string[];
  from: { kind: 'user' | 'agent'; id: string }[];
  channelIds: string[];
  has: ChatSearchHas[];
  is: ChatSearchIs[];
  after: Date | null;
  before: Date | null;
}

export function chatSearchFilters(params: ChatSearchParams, now: Date = new Date()): ChatSearchFilters {
  const parsed = parseChatSearch(params.q);
  const has = new Set<ChatSearchHas>(params.has ?? []);
  const is = new Set<ChatSearchIs>(params.is ?? []);
  const dates: { op: ChatSearchDateOperator; range: SearchDateRange }[] = [];
  for (const t of parsed.tokens) {
    if (t.op === 'has') {
      const v = parseHasValue(t.value);
      if (v) has.add(v);
    } else if (t.op === 'is') {
      const v = parseIsValue(t.value);
      if (v) is.add(v);
    } else if (isDateOperator(t.op)) {
      const range = parseSearchDate(t.value, now);
      if (range) dates.push({ op: t.op, range });
    }
  }
  const w = dateWindow(dates);
  const after = [w.after, params.after ? new Date(params.after) : null].filter((d): d is Date => !!d);
  const before = [w.before, params.before ? new Date(params.before) : null].filter((d): d is Date => !!d);
  return {
    terms: parsed.terms,
    phrases: parsed.phrases,
    excludes: parsed.excludes,
    from: (params.from ?? []).map((r) => {
      const [kind, id] = r.split(':') as ['user' | 'agent', string];
      return { kind: kind.toLowerCase() as 'user' | 'agent', id: id.toLowerCase() };
    }),
    channelIds: [...new Set([...(params.in ?? []), ...(params.channelId ? [params.channelId] : [])].map((x) => x.toLowerCase()))],
    has: [...has],
    is: [...is],
    after: after.length ? new Date(Math.max(...after.map((d) => d.getTime()))) : null,
    before: before.length ? new Date(Math.min(...before.map((d) => d.getTime()))) : null,
  };
}

/** Nothing to search for (no text and no filter) — the endpoint answers with no results. */
export function isEmptyChatSearch(f: ChatSearchFilters): boolean {
  return !f.terms.length && !f.phrases.length && !f.excludes.length && !f.from.length && !f.channelIds.length && !f.has.length && !f.is.length && !f.after && !f.before;
}
