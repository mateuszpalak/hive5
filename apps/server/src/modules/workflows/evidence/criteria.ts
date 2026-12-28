import { createHash } from 'node:crypto';

export interface ParsedCriterion {
  key: string;
  id: string;
  text: string;
  ciCheck: string | null;
}

const ID = String.raw`AC-[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*`;
const REFERENCE = String.raw`(?:\s*\([^()]*\))?`;
const LIST_MARK = String.raw`(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?`;
const BOLD_ITEM = new RegExp(String.raw`^(?:${LIST_MARK})?(?:\*\*|__)(${ID})${REFERENCE}\s*(?::\s*(?:\*\*|__)|(?:\*\*|__)\s*[:.–-]?)\s*(.*)$`);
const PLAIN_ITEM = new RegExp(String.raw`^${LIST_MARK}(${ID})${REFERENCE}\s*:\s*(.*)$`);
const HEADING_ITEM = new RegExp(String.raw`^#{1,6}\s+(?:\*\*)?(${ID})${REFERENCE}(?:\*\*)?\s*[:.–-]?\s*(.*)$`);
const TABLE_ROW = new RegExp(String.raw`^\s*\|\s*(?:\*\*)?(${ID})${REFERENCE}(?:\*\*)?\s*\|\s*(.*?)\s*\|?\s*$`);
const CI_CHECK = /\s*\(CI:\s*(.{1,200})\)\s*\.?$/i;
const FENCE = /^\s*(?:```|~~~)/;
const TOP_LEVEL_BLOCK = /^(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|\||---)/;

interface Draft {
  id: string;
  lines: string[];
  underHeading: boolean;
}

function startOf(line: string): Draft | null {
  const heading = HEADING_ITEM.exec(line);
  if (heading) return { id: heading[1]!, lines: [heading[2]!], underHeading: true };
  const item = BOLD_ITEM.exec(line) ?? PLAIN_ITEM.exec(line);
  return item ? { id: item[1]!, lines: [item[2]!], underHeading: false } : null;
}

function listed(markdown: string): Draft[] {
  const out: Draft[] = [];
  let open: Draft | null = null;
  let fenced = false;
  let afterBlank = false;
  for (const line of markdown.split(/\r\n?|\n/)) {
    if (FENCE.test(line)) {
      fenced = !fenced;
      continue;
    }
    const start = fenced ? null : startOf(line);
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

function tabled(markdown: string): Draft[] {
  return markdown.split(/\r\n?|\n/).flatMap((line) => {
    const row = TABLE_ROW.exec(line);
    return row ? [{ id: row[1]!, lines: [row[2]!.split(/\s*\|\s*/).join(' · ')], underHeading: false }] : [];
  });
}

function plainText(lines: string[]): string {
  return lines
    .join('\n')
    .replace(/(\*{1,3})(?=\S)([^*\n]+?)\1/g, '$2')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

export function parseCriteria(markdown: string): ParsedCriterion[] {
  const items = listed(markdown);
  const seen = new Map<string, number>();
  return (items.length ? items : tabled(markdown)).map((item) => {
    const id = item.id.toUpperCase();
    const full = plainText(item.lines);
    const ci = CI_CHECK.exec(full);
    const text = ci ? full.slice(0, ci.index).trim() : full;
    const base = `${id}:${createHash('sha256').update(text.replace(/\s+/g, ' ')).digest('hex').slice(0, 16)}`;
    const repeat = (seen.get(base) ?? 0) + 1;
    seen.set(base, repeat);
    return { key: repeat > 1 ? `${base}:${repeat}` : base, id, text, ciCheck: ci ? ci[1]!.trim() : null };
  });
}

export function duplicateIds(criteria: readonly Pick<ParsedCriterion, 'id'>[]): string[] {
  const count = new Map<string, number>();
  for (const c of criteria) count.set(c.id, (count.get(c.id) ?? 0) + 1);
  return [...count].filter(([, n]) => n > 1).map(([id]) => id);
}
