import type { LanguageFamily } from './files.ts';

/**
 * Language-aware chunking of source files without a parser: a file is cut at the starts of
 * top-level declarations (line at the lowest indentation that does not close a block), with the
 * comments / decorators right above a declaration kept together with it. Small neighbouring
 * declarations are packed into one chunk; a declaration that is too large is cut at its own
 * members (the next indentation level) and, as a last resort, at blank lines. Markdown is cut at
 * headings. Every chunk knows its line range and the first symbol it declares.
 *
 * Bump CODE_CHUNKER_VERSION when the output changes for the same input: every file is then
 * re-chunked on the next sync.
 */
export const CODE_CHUNKER_VERSION = 1;

export interface CodeChunk {
  index: number;
  /** 1-based, inclusive */
  startLine: number;
  endLine: number;
  symbol: string | null;
  /** declaration line of the enclosing unit (pieces of a large class / module) */
  context: string | null;
  content: string;
  /** what is embedded (path + symbol + context line + code) */
  embedText: string;
}

/** Text embedded for a chunk (also rebuilt from stored rows by the indexer). */
export function codeEmbedText(c: { path: string; symbol: string | null; context: string | null; content: string }, maxChars = DEFAULTS.maxChars): string {
  const header = [c.path + (c.symbol ? ` · ${c.symbol}` : ''), c.context].filter(Boolean).join('\n');
  return `${header}\n${c.content}`.slice(0, maxChars + 400);
}

export interface CodeChunkOptions {
  maxLines?: number;
  maxChars?: number;
  maxChunks?: number;
}

const DEFAULTS = { maxLines: 60, maxChars: 1800, maxChunks: 200 };

const CLOSING = /^(?:[}\])]|end\b|else\b|elif\b|elsif\b|except\b|finally\b|catch\b|rescue\b|ensure\b|when\b|case\b.*:$|default:|<\/|\*\/|-->|EOF\b|\);?$)/;
const COMMENT = /^(?:\/\/|\/\*|\*|#(?!\[)|--|"""|'''|;;|<!--)/;
const DECORATOR = /^(?:@[\w.]+|#\[)/;

function indentOf(line: string): number {
  let n = 0;
  for (const ch of line) {
    if (ch === ' ') n += 1;
    else if (ch === '\t') n += 4;
    else break;
  }
  return n;
}

const blank = (line: string) => line.trim() === '';

function isStart(line: string, indent: number, family: LanguageFamily): boolean {
  if (blank(line) || indentOf(line) !== indent) return false;
  const t = line.trim();
  if (family === 'markdown') return /^#{1,6}\s/.test(t);
  if (CLOSING.test(t)) return false;
  return true;
}

/** Move a start up over the comments / decorators directly above it. */
function withLeadingComments(lines: string[], start: number, lower: number, indent: number): number {
  let s = start;
  while (s - 1 >= lower) {
    const prev = lines[s - 1]!;
    if (blank(prev) || indentOf(prev) !== indent) break;
    const t = prev.trim();
    if (!(COMMENT.test(t) || DECORATOR.test(t))) break;
    s -= 1;
  }
  return s;
}

/** Starts of the units inside [from, to) at the given indentation. */
function unitStarts(lines: string[], from: number, to: number, indent: number, family: LanguageFamily): number[] {
  const starts: number[] = [];
  let i = from;
  while (i < to) {
    const line = lines[i]!;
    if (isStart(line, indent, family)) {
      // a comment block directly followed by a declaration is one unit with it
      const t = line.trim();
      const s = withLeadingComments(lines, i, starts.length ? starts[starts.length - 1]! + 1 : from, indent);
      if (!(COMMENT.test(t) || DECORATOR.test(t)) || family === 'markdown') {
        if (starts[starts.length - 1] !== s) starts.push(Math.max(s, from));
      }
    }
    i += 1;
  }
  if (starts[0] !== from) starts.unshift(from);
  return [...new Set(starts)].sort((a, b) => a - b);
}

function size(lines: string[], from: number, to: number): { lines: number; chars: number } {
  let chars = 0;
  for (let i = from; i < to; i++) chars += lines[i]!.length + 1;
  return { lines: to - from, chars };
}

interface Range {
  from: number;
  to: number;
  /** declaration line of the enclosing unit when this range is a piece of it */
  context: string | null;
}

/** Hard split at blank lines (or every maxLines) of a range without usable structure. */
function splitFlat(lines: string[], from: number, to: number, o: Required<CodeChunkOptions>, context: string | null): Range[] {
  const out: Range[] = [];
  let start = from;
  while (start < to) {
    let end = start;
    let chars = 0;
    let lastBlank = -1;
    while (end < to && end - start < o.maxLines && chars + lines[end]!.length + 1 <= o.maxChars) {
      chars += lines[end]!.length + 1;
      if (blank(lines[end]!) && end > start) lastBlank = end;
      end += 1;
    }
    if (end === start)
      end = start + 1; // one huge line
    else if (end < to && lastBlank > start + (end - start) / 2) end = lastBlank;
    out.push({ from: start, to: end, context });
    start = end;
  }
  return out;
}

function pack(lines: string[], from: number, to: number, family: LanguageFamily, o: Required<CodeChunkOptions>, depth: number, context: string | null): Range[] {
  const s = size(lines, from, to);
  if (s.lines <= o.maxLines && s.chars <= o.maxChars) return [{ from, to, context }];
  if (depth > 4) return splitFlat(lines, from, to, o, context);

  // lowest indentation inside the range (excluding the unit's own first line when nested)
  const bodyFrom = depth === 0 ? from : from + 1;
  let indent = Infinity;
  for (let i = bodyFrom; i < to; i++) if (!blank(lines[i]!)) indent = Math.min(indent, indentOf(lines[i]!));
  if (!Number.isFinite(indent)) return splitFlat(lines, from, to, o, context);

  const starts = unitStarts(lines, bodyFrom, to, indent, family);
  if (depth > 0 && bodyFrom > from) starts[0] = from; // keep the declaration line with its first member
  if (starts.length <= 1) {
    // markdown without headings at this level: plain paragraphs
    if (family === 'markdown') return pack(lines, from, to, 'plain', o, depth + 1, context);
    // the whole range is one declaration (a file that is one big class): descend into its members
    if (depth === 0 && to - from > 2) return pack(lines, from, to, family, o, depth + 1, context ?? lines[from]!.trim().slice(0, 160));
    return splitFlat(lines, from, to, o, context);
  }

  const out: Range[] = [];
  let cur: Range | null = null;
  for (let u = 0; u < starts.length; u++) {
    const a = starts[u]!;
    const b = u + 1 < starts.length ? starts[u + 1]! : to;
    const unit = size(lines, a, b);
    if (unit.lines > o.maxLines || unit.chars > o.maxChars) {
      if (cur) out.push(cur);
      cur = null;
      const head = lines[a]!.trim().slice(0, 160);
      const inner = family === 'markdown' ? 'plain' : family;
      out.push(...pack(lines, a, b, inner, o, depth + 1, context ?? head));
      continue;
    }
    if (cur && size(lines, cur.from, b).lines <= o.maxLines && size(lines, cur.from, b).chars <= o.maxChars) {
      cur.to = b;
    } else {
      if (cur) out.push(cur);
      cur = { from: a, to: b, context };
    }
  }
  if (cur) out.push(cur);
  return out;
}

const SYMBOL_PATTERNS: RegExp[] = [
  /\bfunc\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/,
  /\b(?:function\*?|class|interface|enum|struct|trait|union|protocol|record|object|module|namespace|def|defp|defmodule|fn|macro_rules!)\s+([A-Za-z_$][\w$!?.]*)/,
  /\btype\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*=/,
  /\bimpl(?:<[^>]*>)?\s+(?:[\w:<>, ]+\s+for\s+)?([A-Za-z_][\w:]*)/,
  /\b(?:const|let|var|val)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=/,
  /\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW|FUNCTION|INDEX|TYPE|TRIGGER|MATERIALIZED VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w."]+)/i,
  /^\s*(?:public|private|protected|static|async|override|readonly|\s)*\s*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^{]+)?\{\s*$/,
];

export function symbolOf(content: string, family: LanguageFamily): string | null {
  const lines = content.split('\n');
  if (family === 'markdown') {
    const h = lines.find((l) => /^#{1,6}\s/.test(l.trim()));
    return h
      ? h
          .trim()
          .replace(/^#+\s*/, '')
          .slice(0, 120)
      : null;
  }
  for (const line of lines) {
    const t = line.trim();
    if (!t || COMMENT.test(t)) continue;
    for (const re of SYMBOL_PATTERNS) {
      const m = re.exec(line);
      if (m?.[1] && !/^(if|for|while|switch|return|catch|function)$/.test(m[1])) return m[1].slice(0, 120);
    }
  }
  return null;
}

/** Chunks of one source file. */
export function chunkCode(text: string, file: { path: string; family: LanguageFamily }, opts: CodeChunkOptions = {}): CodeChunk[] {
  const o = { ...DEFAULTS, ...opts };
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  if (lines.every(blank)) return [];
  const ranges = pack(lines, 0, lines.length, file.family, o, 0, null);
  const chunks: CodeChunk[] = [];
  for (const r of ranges) {
    let { from, to } = r;
    while (from < to && blank(lines[from]!)) from += 1;
    while (to > from && blank(lines[to - 1]!)) to -= 1;
    if (from >= to) continue;
    const content = lines.slice(from, to).join('\n');
    const symbol = symbolOf(content, file.family);
    const context = r.context && !content.startsWith(r.context) ? r.context : null;
    chunks.push({ index: chunks.length, startLine: from + 1, endLine: to, symbol, context, content, embedText: codeEmbedText({ path: file.path, symbol, context, content }, o.maxChars) });
    if (chunks.length >= o.maxChunks) break;
  }
  return chunks;
}
