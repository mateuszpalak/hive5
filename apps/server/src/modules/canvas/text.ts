import { CANVAS_MAX_BYTES } from '@hive/contracts';

export function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

export function normalizeBody(body: string): string {
  const text = body.replace(/\r\n?/g, '\n');
  return text.trim() === '' ? '' : `${text.replace(/\s+$/u, '')}\n`;
}

export function exceedsLimit(body: string, title = ''): boolean {
  return byteLength(body) + byteLength(title) > CANVAS_MAX_BYTES;
}

const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;

const normHeading = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

export function appendToSection(body: string, text: string, section?: string | null): string {
  const addition = text.replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '');
  if (!addition) return body;
  const base = body.replace(/\r\n?/g, '\n').replace(/\s+$/u, '');
  if (!section?.trim()) return normalizeBody(base ? `${base}\n\n${addition}` : addition);

  const lines = base === '' ? [] : base.split('\n');
  const wanted = normHeading(section.replace(/^#+\s*/, ''));
  let inFence = false;
  let start = -1;
  let level = 0;
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const m = HEADING_RE.exec(line);
    if (!m) continue;
    const lvl = m[1]!.length;
    if (start === -1) {
      if (normHeading(m[2]!) === wanted) {
        start = i;
        level = lvl;
      }
    } else if (lvl <= level) {
      end = i;
      break;
    }
  }
  if (start === -1) {
    const heading = `## ${section.trim().replace(/^#+\s*/, '')}`;
    return normalizeBody(base ? `${base}\n\n${heading}\n\n${addition}` : `${heading}\n\n${addition}`);
  }
  let insertAt = end;
  while (insertAt > start + 1 && lines[insertAt - 1]!.trim() === '') insertAt--;
  const before = lines.slice(0, insertAt);
  const after = lines.slice(end);
  const onlyHeading = insertAt === start + 1;
  const continuesList = !onlyHeading && isListItem(addition) && isListItem(lines[insertAt - 1]!);
  const out = [...before, ...(continuesList ? [] : ['']), addition];
  if (after.length) out.push('', ...after);
  return normalizeBody(out.join('\n'));
}

function isListItem(line: string): boolean {
  return /^\s*(?:[-*+]|\d+[.)])\s+/.test(line);
}

export function lineStats(before: string, after: string): { added: number; removed: number } {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  const counts = new Map<string, number>();
  for (const l of a) counts.set(l, (counts.get(l) ?? 0) + 1);
  let added = 0;
  for (const l of b) {
    const c = counts.get(l) ?? 0;
    if (c > 0) counts.set(l, c - 1);
    else added++;
  }
  let removed = 0;
  for (const c of counts.values()) removed += c;
  return { added, removed };
}
