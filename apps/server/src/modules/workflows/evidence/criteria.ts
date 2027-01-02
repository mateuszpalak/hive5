import { createHash } from 'node:crypto';

export interface ParsedCriterion {
  key: string;
  id: string;
  text: string;
  ciCheck: string | null;
  deviceCheck: string | null;
}

const REFERENCE = String.raw`(?:\s*\([^()]*\))?`;
const LIST_MARK = String.raw`(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?`;

interface ItemForms {
  bold: RegExp;
  plain: RegExp;
  heading: RegExp;
  row: RegExp;
}

export function itemForms(prefix: string): ItemForms {
  const id = String.raw`(?:${prefix})-[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*`;
  return {
    bold: new RegExp(String.raw`^(?:${LIST_MARK})?(?:\*\*|__)(${id})${REFERENCE}\s*(?::\s*(?:\*\*|__)|(?:\*\*|__)\s*[:.–-]?)\s*(.*)$`),
    plain: new RegExp(String.raw`^${LIST_MARK}(${id})${REFERENCE}\s*:\s*(.*)$`),
    heading: new RegExp(String.raw`^#{1,6}\s+(?:\*\*)?(${id})${REFERENCE}(?:\*\*)?\s*[:.–-]?\s*(.*)$`),
    row: new RegExp(String.raw`^\s*\|\s*(?:\*\*)?(${id})${REFERENCE}(?:\*\*)?\s*\|\s*(.*?)\s*\|?\s*$`),
  };
}

const CRITERION = itemForms('AC');
const MARK = /\s*\((CI|Device):\s*((?:(?!\((?:CI|Device):).){1,200})\)\s*\.?$/i;
const FENCE = /^\s*(?:```|~~~)/;
const TOP_LEVEL_BLOCK = /^(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|\||---)/;

export interface ListedItem {
  id: string;
  lines: string[];
  underHeading: boolean;
}

function startOf(line: string, forms: ItemForms): ListedItem | null {
  const heading = forms.heading.exec(line);
  if (heading) return { id: heading[1]!, lines: [heading[2]!], underHeading: true };
  const item = forms.bold.exec(line) ?? forms.plain.exec(line);
  return item ? { id: item[1]!, lines: [item[2]!], underHeading: false } : null;
}

export function listedItems(markdown: string, forms: ItemForms): ListedItem[] {
  const out: ListedItem[] = [];
  let open: ListedItem | null = null;
  let fenced = false;
  let afterBlank = false;
  for (const line of markdown.split(/\r\n?|\n/)) {
    if (FENCE.test(line)) {
      fenced = !fenced;
      continue;
    }
    const start = fenced ? null : startOf(line, forms);
    if (start) {
      out.push(start);
      open = start;
    } else if (open && !fenced) {
      const indented = /^\s+\S/.test(line);
      const ends = open.underHeading ? /^#{1,6}\s/.test(line) : !indented && line.trim() !== '' && (afterBlank || TOP_LEVEL_BLOCK.test(line));
      if (ends) open = null;
      else open.lines.push(line.trim());
    }
    afterBlank = line.trim() === '';
  }
  return out;
}

export function tabledItems(markdown: string, forms: ItemForms): ListedItem[] {
  return markdown.split(/\r\n?|\n/).flatMap((line) => {
    const row = forms.row.exec(line);
    return row ? [{ id: row[1]!, lines: [row[2]!.split(/\s*\|\s*/).join(' · ')], underHeading: false }] : [];
  });
}

export function plainText(lines: string[]): string {
  return lines
    .join('\n')
    .replace(/(\*{1,3})(?=\S)([^*\n]+?)\1/g, '$2')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function withoutMarks(full: string): Pick<ParsedCriterion, 'text' | 'ciCheck' | 'deviceCheck'> {
  const marks = { ciCheck: null as string | null, deviceCheck: null as string | null };
  let text = full;
  for (;;) {
    const mark = MARK.exec(text);
    const kind = mark?.[1]!.toLowerCase() === 'ci' ? 'ciCheck' : 'deviceCheck';
    if (!mark || marks[kind] !== null) return { text, ...marks };
    marks[kind] = mark[2]!.trim();
    text = text.slice(0, mark.index).trim();
  }
}

export function parseCriteria(markdown: string): ParsedCriterion[] {
  const items = listedItems(markdown, CRITERION);
  const seen = new Map<string, number>();
  return (items.length ? items : tabledItems(markdown, CRITERION)).map((item) => {
    const id = item.id.toUpperCase();
    const { text, ciCheck, deviceCheck } = withoutMarks(plainText(item.lines));
    const base = `${id}:${createHash('sha256').update(text.replace(/\s+/g, ' ')).digest('hex').slice(0, 16)}`;
    const repeat = (seen.get(base) ?? 0) + 1;
    seen.set(base, repeat);
    return { key: repeat > 1 ? `${base}:${repeat}` : base, id, text, ciCheck, deviceCheck };
  });
}

export function duplicateIds(criteria: readonly Pick<ParsedCriterion, 'id'>[]): string[] {
  const count = new Map<string, number>();
  for (const c of criteria) count.set(c.id, (count.get(c.id) ?? 0) + 1);
  return [...count].filter(([, n]) => n > 1).map(([id]) => id);
}
