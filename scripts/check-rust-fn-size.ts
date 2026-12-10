import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const CRATES = ['crates/hive5-core', 'apps/desktop/src-tauri'];
const BASELINE_PATH = 'scripts/rust-fn-size-baseline.json';
const ALLOW_ATTRIBUTE = /^#\[allow\(clippy::too_many_lines\)\]/;
const ASYNC_PREFIX = /\basync\s+(?:unsafe\s+)?$/;
const THRESHOLD_SETTING = /^too-many-lines-threshold\s*=\s*(\d+)\s*$/m;

type Baseline = Record<string, number>;

interface RustFn {
  key: string;
  line: number;
  bodyLines: number;
  allowed: boolean;
}

function thresholdOf(crate: string): number {
  const match = THRESHOLD_SETTING.exec(readFileSync(`${crate}/clippy.toml`, 'utf8'));
  if (!match) throw new Error(`${crate}/clippy.toml has no too-many-lines-threshold`);
  return Number(match[1]);
}

function rustFiles(crate: string): string[] {
  return execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', crate], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter((path) => path.endsWith('.rs'));
}

function isIdentStart(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z_]/.test(ch);
}

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

function skipBlockComment(src: string, start: number): number {
  let depth = 0;
  let i = start;
  while (i < src.length) {
    if (src.startsWith('/*', i)) {
      depth += 1;
      i += 2;
    } else if (src.startsWith('*/', i)) {
      depth -= 1;
      i += 2;
      if (depth === 0) return i;
    } else {
      i += 1;
    }
  }
  return i;
}

function skipQuoted(src: string, start: number): number {
  let i = start + 1;
  while (i < src.length && src[i] !== '"') i += src[i] === '\\' ? 2 : 1;
  return i + 1;
}

function rawStringEnd(src: string, start: number): number | null {
  let i = start;
  let hashes = 0;
  while (src[i] === '#') {
    hashes += 1;
    i += 1;
  }
  if (src[i] !== '"') return null;
  const end = src.indexOf(`"${'#'.repeat(hashes)}`, i + 1);
  return end === -1 ? src.length : end + 1 + hashes;
}

function skipCharOrLifetime(src: string, start: number): number {
  if (src[start + 1] === '\\') {
    const end = src.indexOf("'", start + 3);
    return end === -1 ? src.length : end + 1;
  }
  const next = src.codePointAt(start + 1);
  const width = next !== undefined && next > 0xffff ? 2 : 1;
  if (src[start + 1 + width] === "'") return start + 2 + width;
  return start + 1;
}

function countClippyLines(snippet: string): number {
  let count = 0;
  let inComment = false;
  for (const rawLine of snippet.split('\n')) {
    let line = rawLine;
    let code = false;
    for (;;) {
      line = line.trimStart();
      if (line.length === 0) break;
      if (inComment) {
        const end = line.indexOf('*/');
        if (end === -1) break;
        line = line.slice(end + 2);
        inComment = false;
        continue;
      }
      const multi = line.includes('/*') ? line.indexOf('/*') : line.length;
      const single = line.includes('//') ? line.indexOf('//') : line.length;
      code ||= multi > 0 && single > 0;
      if (multi < single) {
        line = line.slice(multi + 2);
        inComment = true;
        continue;
      }
      break;
    }
    if (code) count += 1;
  }
  return count;
}

function lineAt(src: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i += 1) if (src[i] === '\n') line += 1;
  return line;
}

interface Opening {
  name: string;
  line: number;
  allowed: boolean;
  isAsync: boolean;
}

function scanFunctions(path: string, src: string): RustFn[] {
  const found: RustFn[] = [];
  const bodies = new Map<number, { fn: Opening; start: number }>();
  let pendingAllow = false;
  let signature: Opening | null = null;
  let parens = 0;
  let depth = 0;
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (src.startsWith('//', i)) {
      const end = src.indexOf('\n', i);
      i = end === -1 ? src.length : end;
    } else if (src.startsWith('/*', i)) {
      i = skipBlockComment(src, i);
    } else if (ch === '"') {
      i = skipQuoted(src, i);
    } else if (ch === "'") {
      i = skipCharOrLifetime(src, i);
    } else if (ch === '#' && ALLOW_ATTRIBUTE.test(src.slice(i, i + 40))) {
      pendingAllow = true;
      i += src.slice(i).indexOf(']') + 1;
    } else if (isIdentStart(ch) && !isIdentChar(src[i - 1])) {
      let end = i;
      while (isIdentChar(src[end])) end += 1;
      const word = src.slice(i, end);
      const raw = word === 'r' || word === 'br' || word === 'cr' ? rawStringEnd(src, end) : null;
      if (raw !== null) {
        i = raw;
        continue;
      }
      if ((word === 'b' || word === 'c') && src[end] === '"') {
        i = skipQuoted(src, end);
        continue;
      }
      if (word === 'b' && src[end] === "'") {
        i = skipCharOrLifetime(src, end);
        continue;
      }
      if (word === 'fn') {
        let nameStart = end;
        while (/\s/.test(src[nameStart] ?? '')) nameStart += 1;
        let nameEnd = nameStart;
        while (isIdentChar(src[nameEnd])) nameEnd += 1;
        if (nameEnd > nameStart && signature === null) {
          signature = { name: src.slice(nameStart, nameEnd), line: lineAt(src, i), allowed: pendingAllow, isAsync: ASYNC_PREFIX.test(src.slice(Math.max(0, i - 40), i)) };
          parens = 0;
        }
        pendingAllow = false;
      }
      i = end;
    } else {
      if (ch === '(' || ch === '[') parens += 1;
      else if (ch === ')' || ch === ']') parens -= 1;
      else if (ch === ';') {
        if (signature !== null && parens === 0) signature = null;
        pendingAllow = false;
      } else if (ch === '{') {
        if (signature !== null && parens === 0) {
          bodies.set(depth, { fn: signature, start: i });
          signature = null;
        } else {
          pendingAllow = false;
        }
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        pendingAllow = false;
        const body = bodies.get(depth);
        if (body) {
          bodies.delete(depth);
          found.push({
            key: `${path}::${body.fn.name}`,
            line: body.fn.line,
            bodyLines: countClippyLines(body.fn.isAsync ? src.slice(body.start, i + 1) : src.slice(body.start + 1, i)),
            allowed: body.fn.allowed,
          });
        }
      }
      i += 1;
    }
  }
  return found;
}

function readBaseline(): Baseline {
  return JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as Baseline;
}

const update = process.argv.includes('--update');
const baseline = readBaseline();
const problems: string[] = [];
const measured: Baseline = {};
const seen = new Set<string>();

for (const crate of CRATES) {
  const threshold = thresholdOf(crate);
  for (const path of rustFiles(crate)) {
    for (const fn of scanFunctions(path, readFileSync(path, 'utf8'))) {
      const where = `${path}:${fn.line} ${fn.key.slice(path.length + 2)}`;
      if (!fn.allowed) {
        if (fn.bodyLines > threshold) problems.push(`${where}: ${fn.bodyLines} lines > ${threshold}; split it`);
        continue;
      }
      if (seen.has(fn.key)) {
        problems.push(`${where}: another allowed function in this file has the same name; rename one`);
        continue;
      }
      seen.add(fn.key);
      measured[fn.key] = fn.bodyLines;
      const limit = baseline[fn.key];
      if (fn.bodyLines <= threshold) {
        problems.push(`${where}: ${fn.bodyLines} lines, under ${threshold}; remove the allow and its baseline entry`);
      } else if (limit === undefined) {
        problems.push(`${where}: new #[allow(clippy::too_many_lines)] (${fn.bodyLines} lines); split the function`);
      } else if (fn.bodyLines > limit) {
        problems.push(`${where}: grew from ${limit} to ${fn.bodyLines} lines; split it instead`);
      } else if (fn.bodyLines < limit && !update) {
        problems.push(`${where}: shrank from ${limit} to ${fn.bodyLines} lines; run with --update to lock it in`);
      }
    }
  }
}

for (const key of Object.keys(baseline)) {
  if (!seen.has(key)) {
    if (update) continue;
    problems.push(`${key}: in ${BASELINE_PATH} but has no #[allow(clippy::too_many_lines)]; drop the entry`);
  }
}

if (update) {
  const next: Baseline = {};
  for (const key of Object.keys(measured).sort()) {
    const limit = baseline[key];
    if (limit !== undefined) next[key] = Math.min(limit, measured[key]!);
  }
  writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 2)}\n`);
}

if (problems.length > 0) {
  console.error(`Rust function size (clippy too_many_lines, D92): ${problems.length} problem(s):`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(`Rust function size: ${Object.keys(measured).length} baselined function(s), none grew.`);
