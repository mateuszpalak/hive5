export type MarkdownPart = { kind: 'text'; text: string } | { kind: 'section'; title: string; body: string };

const OPENING_RE = /^ {0,3}(\+{3}|>{3})[ \t]+(\S.*)$/;
const CLOSING_RE = /^ {0,3}(\+{3}|>{3})[ \t]*$/;
const FENCE_RE = /^\s*(`{3,}|~{3,})/;
const HEADING_MARK_RE = /^#{1,6}[ \t]+/;

function linesInCode(lines: readonly string[]): boolean[] {
  let fence: string | null = null;
  return lines.map((line) => {
    const mark = FENCE_RE.exec(line)?.[1]?.[0];
    const inside = fence !== null;
    if (mark && fence === null) fence = mark;
    else if (mark === fence) fence = null;
    return inside || mark !== undefined;
  });
}

function closingLine(lines: readonly string[], inCode: readonly boolean[], start: number, marker: string): number {
  let depth = 1;
  for (let i = start + 1; i < lines.length; i++) {
    if (inCode[i]) continue;
    if (CLOSING_RE.exec(lines[i]!)?.[1] === marker) depth--;
    else if (OPENING_RE.exec(lines[i]!)?.[1] === marker) depth++;
    if (depth === 0) return i;
  }
  return -1;
}

export function splitCollapsibleSections(md: string): MarkdownPart[] {
  if (!md.includes('+++') && !md.includes('>>>')) return [{ kind: 'text', text: md }];
  const lines = md.split(/\r?\n/);
  const inCode = linesInCode(lines);
  const parts: MarkdownPart[] = [];
  let text: string[] = [];
  const flushText = () => {
    if (text.some((line) => line.trim())) parts.push({ kind: 'text', text: text.join('\n') });
    text = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const opening = inCode[i] ? null : OPENING_RE.exec(lines[i]!);
    const end = opening ? closingLine(lines, inCode, i, opening[1]!) : -1;
    if (!opening || end < 0) {
      text.push(lines[i]!);
      continue;
    }
    flushText();
    parts.push({ kind: 'section', title: opening[2]!.replace(HEADING_MARK_RE, '').trim(), body: lines.slice(i + 1, end).join('\n') });
    i = end;
  }
  flushText();
  return parts;
}
