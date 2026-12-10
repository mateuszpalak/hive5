import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

interface TsNode {
  kind: number;
  pos: number;
  end: number;
  expression?: unknown;
  getChildren(sourceFile: TsNode): TsNode[];
  getStart(sourceFile: TsNode): number;
}

interface TsCommentRange {
  pos: number;
  end: number;
}

interface TypeScriptApi {
  ScriptKind: { TS: number; TSX: number; JS: number };
  ScriptTarget: { Latest: number };
  SyntaxKind: { JsxText: number; JsxExpression: number };
  createSourceFile(name: string, text: string, target: number, setParents: boolean, kind: number): TsNode;
  getLeadingCommentRanges(text: string, pos: number): TsCommentRange[] | undefined;
  getTrailingCommentRanges(text: string, pos: number): TsCommentRange[] | undefined;
}

const ts = createRequire(new URL('../tools/eslint-config/package.json', import.meta.url))('typescript') as TypeScriptApi;

type Language = 'ts' | 'rust' | 'css' | 'shell' | 'yaml' | 'toml';

interface Comment {
  start: number;
  end: number;
  allowed?: boolean;
}

const GENERATED = new Set(['apps/web/src/platform/bindings.ts']);

const TOOL_DIRECTIVES = [
  /^\/[/*]\s*eslint-(disable|enable)/,
  /^\/[/*]\s*eslint\s/,
  /^\/[/*]\s*global\s/,
  /@ts-(expect-error|ignore|nocheck|check)\b/,
  /^\/\/\/\s*<reference\s/,
  /prettier-ignore/,
  /@vite-ignore/,
  /@vitest-environment/,
  /[@#]__PURE__/,
  /^\/[/*]\s*(c8|v8|istanbul)\s+ignore/,
  /^#\s*shellcheck\s/,
  /^#\s*yaml-language-server:/,
  /^#:schema\s/,
  /^\/\/\s*SAFETY:/,
];

const LICENCE_NOTICE = /SPDX-License-Identifier|\bCopyright\b|\(c\)\s+\d{4}|©|Licensed under|^\/\*!/;

const PROVENANCE = /\b(NOTICE|THIRD_PARTY_NOTICES(\.md)?|LOGOS\.md)\b/;

const PINNED_ACTION = /\buses:\s*\S+@[0-9a-f]{40}\s*$/;

const GROUP_HEAD = /^(\/\/\s*SAFETY:)/;

const LATEST_ONLY = /^((?:plugins\/[^/]+)|(?:catalog\/[^/]+\/[^/]+))\/(\d+)\.(\d+)\.(\d+)\//;

export function languageOf(path: string, text: string): Language | null {
  if (/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(path)) return 'ts';
  if (path.endsWith('.rs')) return 'rust';
  if (path.endsWith('.css')) return 'css';
  if (path.endsWith('.sh')) return 'shell';
  if (/\.ya?ml$/.test(path)) return 'yaml';
  if (path.endsWith('.toml')) return 'toml';
  if (!/\.[^/]+$/.test(path) && /^#!.*\b(ba|z)?sh\b/.test(text)) return 'shell';
  return null;
}

function isDirectiveOrNotice(text: string): boolean {
  return TOOL_DIRECTIVES.some((re) => re.test(text)) || LICENCE_NOTICE.test(text);
}

function tsComments(path: string, text: string): Comment[] {
  const kind = /\.(tsx|jsx)$/.test(path) ? ts.ScriptKind.TSX : /\.(js|mjs|cjs)$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  const jsxText: Array<[number, number]> = [];
  const found = new Map<number, Comment>();
  const emptyJsx: Comment[] = [];
  const add = (r: TsCommentRange) => {
    if (text.startsWith('#!', r.pos)) return;
    if (jsxText.some(([s, e]) => r.pos >= s && r.pos < e)) return;
    if (!found.has(r.pos)) found.set(r.pos, { start: r.pos, end: r.end });
  };
  const collectJsxText = (node: TsNode) => {
    if (node.kind === ts.SyntaxKind.JsxText) jsxText.push([node.pos, node.end]);
    node.getChildren(sf).forEach(collectJsxText);
  };
  collectJsxText(sf);
  const visit = (node: TsNode) => {
    if (node.kind === ts.SyntaxKind.JsxText) return;
    ts.getLeadingCommentRanges(text, node.pos)?.forEach(add);
    ts.getTrailingCommentRanges(text, node.end)?.forEach(add);
    if (node.kind === ts.SyntaxKind.JsxExpression && !node.expression) {
      emptyJsx.push({ start: node.getStart(sf), end: node.end });
    }
    node.getChildren(sf).forEach(visit);
  };
  visit(sf);
  const comments = [...found.values()];
  for (const c of comments) c.allowed = isDirectiveOrNotice(text.slice(c.start, c.end));
  for (const jsx of emptyJsx) {
    const inner = comments.filter((c) => c.start >= jsx.start && c.end <= jsx.end);
    if (inner.length === 0 || inner.some((c) => c.allowed)) continue;
    for (const c of inner) comments.splice(comments.indexOf(c), 1);
    comments.push(jsx);
  }
  return comments.sort((a, b) => a.start - b.start);
}

const IDENT = /[A-Za-z0-9_]/;

function rustComments(text: string): Comment[] {
  const out: Array<Comment & { doc: boolean }> = [];
  const masked = text.split('');
  const mask = (s: number, e: number) => {
    for (let k = s; k < e; k++) if (masked[k] !== '\n') masked[k] = ' ';
  };
  let i = 0;
  const n = text.length;
  const skipString = (from: number): number => {
    let k = from + 1;
    while (k < n && text[k] !== '"') k += text[k] === '\\' ? 2 : 1;
    return k + 1;
  };
  const rawString = (from: number): number | null => {
    let k = from;
    let hashes = 0;
    while (text[k] === '#') {
      hashes++;
      k++;
    }
    if (text[k] !== '"') return null;
    const close = '"' + '#'.repeat(hashes);
    const end = text.indexOf(close, k + 1);
    return end < 0 ? n : end + close.length;
  };
  while (i < n) {
    const c = text[i]!;
    const prev = i > 0 ? text[i - 1]! : '';
    if (c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i) < 0 ? n : text.indexOf('\n', i);
      const doc = /^\/\/(\/(?!\/)|!)/.test(text.slice(i, i + 4));
      out.push({ start: i, end, doc });
      mask(i, end);
      i = end;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      let depth = 1;
      let k = i + 2;
      while (k < n && depth > 0) {
        if (text[k] === '/' && text[k + 1] === '*') {
          depth++;
          k += 2;
        } else if (text[k] === '*' && text[k + 1] === '/') {
          depth--;
          k += 2;
        } else k++;
      }
      const doc = /^\/\*(\*(?![*/])|!)/.test(text.slice(i, i + 4));
      out.push({ start: i, end: k, doc });
      mask(i, k);
      i = k;
      continue;
    }
    if (!IDENT.test(prev) && /[rbc]/.test(c)) {
      let k = i;
      if ((c === 'b' || c === 'c') && text[k + 1] === 'r') k++;
      if (text[k] === 'r') {
        const end = rawString(k + 1);
        if (end !== null) {
          mask(i, end);
          i = end;
          continue;
        }
      }
      if ((c === 'b' || c === 'c') && text[i + 1] === '"') {
        const end = skipString(i + 1);
        mask(i, end);
        i = end;
        continue;
      }
      if (c === 'b' && text[i + 1] === "'") {
        let k2 = i + 2;
        while (k2 < n && text[k2] !== "'") k2 += text[k2] === '\\' ? 2 : 1;
        mask(i, k2 + 1);
        i = k2 + 1;
        continue;
      }
    }
    if (c === '"') {
      const end = skipString(i);
      mask(i, end);
      i = end;
      continue;
    }
    if (c === "'") {
      if (text[i + 1] === '\\') {
        let k = i + 2;
        while (k < n && text[k] !== "'") k += text[k] === '\\' ? 2 : 1;
        mask(i, k + 1);
        i = k + 1;
        continue;
      }
      const cp = text.codePointAt(i + 1);
      const width = cp !== undefined && cp > 0xffff ? 2 : 1;
      if (text[i + 1 + width] === "'") {
        mask(i, i + 2 + width);
        i += 2 + width;
        continue;
      }
    }
    i++;
  }
  const code = masked.join('');
  const generatorBodies: Array<[number, number]> = [];
  const generatorStarts: number[] = [];
  const attrRe = /#\[[^\]]*\b(JsonSchema|Parser|Args|Subcommand|ValueEnum)\b[^\]]*\]/g;
  for (let m = attrRe.exec(code); m; m = attrRe.exec(code)) {
    if (!/derive/.test(m[0])) continue;
    const rest = code.slice(m.index);
    const head = /^(?:#\[[^\]]*\]|\s|pub(?:\([^)]*\))?)*\b(struct|enum)\b[^{;(]*([{(;])/.exec(rest);
    if (!head) continue;
    let attrStart = m.index;
    for (;;) {
      const before = code.slice(0, attrStart).replace(/\s+$/, '');
      const prevAttr = /#\[[^\]]*\]$/.exec(before);
      if (!prevAttr) break;
      attrStart = prevAttr.index;
    }
    generatorStarts.push(attrStart);
    const open = m.index + head[0].length - 1;
    if (head[2] === ';') continue;
    const [o, cl] = head[2] === '{' ? ['{', '}'] : ['(', ')'];
    let depth = 0;
    let k = open;
    for (; k < code.length; k++) {
      if (code[k] === o) depth++;
      else if (code[k] === cl && --depth === 0) break;
    }
    generatorBodies.push([open, k]);
  }
  return out.map(({ start, end, doc }) => {
    const body = text.slice(start, end);
    let allowed = isDirectiveOrNotice(body);
    if (!allowed && doc) {
      if (generatorBodies.some(([s, e]) => start > s && end <= e)) allowed = true;
      else {
        const after = code.slice(end);
        const lead = /^\s*/.exec(after)![0].length;
        if (generatorStarts.includes(end + lead)) allowed = true;
      }
    }
    return { start, end, allowed };
  });
}

function cssComments(text: string): Comment[] {
  const out: Comment[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"' || c === "'") {
      let k = i + 1;
      while (k < text.length && text[k] !== c) k += text[k] === '\\' ? 2 : 1;
      i = k + 1;
    } else if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      const end = close < 0 ? text.length : close + 2;
      out.push({ start: i, end, allowed: isDirectiveOrNotice(text.slice(i, end)) });
      i = end;
    } else i++;
  }
  return out;
}

function hashComment(text: string, start: number): Comment {
  const nl = text.indexOf('\n', start);
  const end = nl < 0 ? text.length : nl;
  return { start, end, allowed: isDirectiveOrNotice(text.slice(start, end)) };
}

function tomlComments(text: string): Comment[] {
  const out: Comment[] = [];
  let i = 0;
  while (i < text.length) {
    if (text.startsWith('"""', i) || text.startsWith("'''", i)) {
      const q = text.slice(i, i + 3);
      const close = text.indexOf(q, i + 3);
      i = close < 0 ? text.length : close + 3;
    } else if (text[i] === '"') {
      let k = i + 1;
      while (k < text.length && text[k] !== '"' && text[k] !== '\n') k += text[k] === '\\' ? 2 : 1;
      i = k + 1;
    } else if (text[i] === "'") {
      const close = text.indexOf("'", i + 1);
      i = close < 0 ? text.length : close + 1;
    } else if (text[i] === '#') {
      const c = hashComment(text, i);
      out.push(c);
      i = c.end;
    } else i++;
  }
  return out;
}

function yamlComments(text: string): Comment[] {
  const out: Comment[] = [];
  let blockIndent = -1;
  let offset = 0;
  for (const line of text.split('\n')) {
    const indent = /^ */.exec(line)![0].length;
    const blank = line.trim() === '';
    if (blockIndent >= 0 && (blank || indent > blockIndent)) {
      offset += line.length + 1;
      continue;
    }
    blockIndent = -1;
    let quote = '';
    let commentAt = -1;
    for (let k = 0; k < line.length; k++) {
      const c = line[k]!;
      if (quote) {
        if (quote === '"' && c === '\\') k++;
        else if (c === quote) quote = '';
      } else if ((c === '"' || c === "'") && (k === 0 || /[\s:[{,-]/.test(line[k - 1]!))) quote = c;
      else if (c === '#' && (k === 0 || /\s/.test(line[k - 1]!))) {
        commentAt = k;
        break;
      }
    }
    const code = commentAt >= 0 ? line.slice(0, commentAt) : line;
    if (/(^|[:\s-])[|>][-+0-9]*\s*$/.test(code) && /(:|^\s*-)\s+[|>]/.test(code)) {
      blockIndent = indent;
    }
    if (commentAt >= 0) {
      const comment = hashComment(text, offset + commentAt);
      if (PINNED_ACTION.test(code)) comment.allowed = true;
      out.push(comment);
    }
    offset += line.length + 1;
  }
  return out;
}

function shellComments(text: string): Comment[] {
  const out: Comment[] = [];
  const heredocs: Array<{ word: string; strip: boolean }> = [];
  let i = text.startsWith('#!') ? text.indexOf('\n') : 0;
  const n = text.length;
  while (i < n && i >= 0) {
    const c = text[i]!;
    const prev = i > 0 ? text[i - 1]! : '\n';
    if (c === '\n') {
      i++;
      while (heredocs.length > 0) {
        const { word, strip } = heredocs.shift()!;
        for (;;) {
          const nl = text.indexOf('\n', i);
          const line = text.slice(i, nl < 0 ? n : nl);
          i = nl < 0 ? n : nl + 1;
          if ((strip ? line.replace(/^\t+/, '') : line) === word || nl < 0) break;
        }
      }
      continue;
    }
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === "'") {
      const close = text.indexOf("'", i + 1);
      i = close < 0 ? n : close + 1;
      continue;
    }
    if (c === '"' || c === '`') {
      let k = i + 1;
      while (k < n && text[k] !== c) k += text[k] === '\\' ? 2 : 1;
      i = k + 1;
      continue;
    }
    if (c === '<' && text[i + 1] === '<' && text[i + 2] !== '<') {
      const m = /^<<(-?)\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/.exec(text.slice(i));
      if (m) {
        heredocs.push({ word: m[3]!, strip: m[1] === '-' });
        i += m[0].length;
        continue;
      }
    }
    if (c === '#' && /[\s;|&()]/.test(prev)) {
      const cm = hashComment(text, i);
      out.push(cm);
      i = cm.end;
      continue;
    }
    i++;
  }
  return out;
}

function markerOf(body: string): string | null {
  const m = /^(\/\/[/!]?|#)/.exec(body);
  return m ? m[1]! : null;
}

function allowGroups(text: string, comments: Comment[]): Comment[] {
  const groups: Comment[][] = [];
  for (const c of comments) {
    const last = groups.at(-1)?.at(-1);
    const marker = markerOf(text.slice(c.start, c.end));
    if (last && marker !== null && marker === markerOf(text.slice(last.start, last.end)) && /^\n[ \t]*$/.test(text.slice(last.end, c.start))) {
      groups.at(-1)!.push(c);
    } else groups.push([c]);
  }
  for (const group of groups) {
    const joined = group.map((c) => text.slice(c.start, c.end)).join('\n');
    const head = text.slice(group[0]!.start, group[0]!.end);
    const notice = LICENCE_NOTICE.test(joined) || (PROVENANCE.test(joined) && /licen[cs]e|Apache|MIT|OFL/i.test(joined));
    if (notice || GROUP_HEAD.test(head)) for (const c of group) c.allowed = true;
  }
  return comments;
}

export function findComments(path: string, text: string): Comment[] {
  return allowGroups(text, findRawComments(path, text));
}

function findRawComments(path: string, text: string): Comment[] {
  switch (languageOf(path, text)) {
    case 'ts':
      return tsComments(path, text);
    case 'rust':
      return rustComments(text);
    case 'css':
      return cssComments(text);
    case 'shell':
      return shellComments(text);
    case 'yaml':
      return yamlComments(text);
    case 'toml':
      return tomlComments(text);
    default:
      return [];
  }
}

export function removeComments(text: string, comments: Comment[]): string {
  let result = text;
  for (const c of [...comments].sort((a, b) => b.start - a.start)) {
    const lineStart = result.lastIndexOf('\n', c.start - 1) + 1;
    const nl = result.indexOf('\n', c.end);
    const lineEnd = nl < 0 ? result.length : nl;
    const before = result.slice(lineStart, c.start);
    const after = result.slice(c.end, lineEnd);
    if (before.trim() === '' && after.trim() === '') {
      const prevBlank = lineStart >= 2 && /\n[ \t]*\n$/.test(result.slice(0, lineStart));
      const atFileStart = lineStart === 0;
      let cut = nl < 0 ? result.length : nl + 1;
      const nextNl = result.indexOf('\n', cut);
      const nextLine = result.slice(cut, nextNl < 0 ? result.length : nextNl);
      if ((prevBlank || atFileStart) && nextLine.trim() === '' && nextNl >= 0) cut = nextNl + 1;
      result = result.slice(0, lineStart) + result.slice(cut);
    } else if (after.trim() === '') {
      result = result.slice(0, c.start).replace(/[ \t]+$/, '') + result.slice(c.end);
    } else {
      const tail = result.slice(c.end).replace(/^[ \t]+/, '');
      const head = result.slice(0, c.start);
      const glue = /[ \t]$/.test(head) || head.endsWith('\n') ? '' : ' ';
      result = head + (/^[)\]},;]/.test(tail) ? '' : glue) + tail;
    }
  }
  return result;
}

function versionOf(path: string): { item: string; version: number[] } | null {
  const m = LATEST_ONLY.exec(path);
  return m ? { item: m[1]!, version: [Number(m[2]), Number(m[3]), Number(m[4])] } : null;
}

function compare(a: number[], b: number[]): number {
  return a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;
}

function trackedFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean);
}

function main(): void {
  const fix = process.argv.includes('--fix');
  const files = trackedFiles();
  const latest = new Map<string, number[]>();
  for (const path of files) {
    const v = versionOf(path);
    if (!v) continue;
    const known = latest.get(v.item);
    if (!known || compare(v.version, known) > 0) latest.set(v.item, v.version);
  }
  const hits: string[] = [];
  for (const path of files) {
    if (GENERATED.has(path)) continue;
    const v = versionOf(path);
    if (v && compare(v.version, latest.get(v.item)!) < 0) continue;
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      continue;
    }
    const comments = findComments(path, text).filter((c) => !c.allowed);
    if (comments.length === 0) continue;
    if (fix) {
      writeFileSync(path, removeComments(text, comments));
      hits.push(`${path}: ${comments.length}`);
      continue;
    }
    for (const c of comments) {
      const line = text.slice(0, c.start).split('\n').length;
      hits.push(`${path}:${line}: ${text.slice(c.start, c.end).split('\n')[0]!.trim()}`);
    }
  }
  if (fix) {
    console.log(`Removed comments from ${hits.length} file(s).`);
    return;
  }
  if (hits.length > 0) {
    console.error(`${hits.length} comment(s) found (D91). Make the code say it: a name, a type, a constant or a test.`);
    for (const hit of hits) console.error(`  ${hit}`);
    process.exit(1);
  }
  console.log('No comments outside the allowed kinds (D91).');
}

if (import.meta.main) main();
