import { diffArrays, diffLines } from 'diff';

/**
 * Text helpers of the channel canvas: line diff for the revision history and a three-way line
 * merge for „Połącz ręcznie” after a save conflict. Pure (unit tested in canvas.test.ts).
 */

export type DiffRow = { kind: 'same' | 'add' | 'del'; text: string };

const splitLines = (text: string): string[] => {
  if (text === '') return [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

/** Line diff `before` → `after` as rows (deletions before additions). */
export function lineDiff(before: string, after: string): DiffRow[] {
  const rows: DiffRow[] = [];
  for (const change of diffLines(before.replace(/\r\n?/g, '\n'), after.replace(/\r\n?/g, '\n'))) {
    const kind = change.added ? 'add' : change.removed ? 'del' : 'same';
    for (const text of splitLines(change.value)) rows.push({ kind, text });
  }
  return rows;
}

export function diffCounts(rows: DiffRow[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const r of rows) {
    if (r.kind === 'add') added++;
    else if (r.kind === 'del') removed++;
  }
  return { added, removed };
}

/**
 * Collapse long unchanged stretches to `context` lines around changes; a collapsed stretch is
 * returned as `{ kind: 'gap', count }`.
 */
export function collapseRows(rows: DiffRow[], context = 3): (DiffRow | { kind: 'gap'; count: number })[] {
  const keep = new Array<boolean>(rows.length).fill(false);
  rows.forEach((r, i) => {
    if (r.kind === 'same') return;
    for (let j = Math.max(0, i - context); j <= Math.min(rows.length - 1, i + context); j++) keep[j] = true;
  });
  const out: (DiffRow | { kind: 'gap'; count: number })[] = [];
  let gap = 0;
  rows.forEach((r, i) => {
    if (keep[i]) {
      if (gap) out.push({ kind: 'gap', count: gap });
      gap = 0;
      out.push(r);
    } else gap++;
  });
  if (gap) out.push({ kind: 'gap', count: gap });
  return out;
}

interface Edit {
  /** replaced base lines [start, end) */
  start: number;
  end: number;
  lines: string[];
}

function editsOf(base: string[], other: string[]): Edit[] {
  const edits: Edit[] = [];
  let pos = 0;
  let current: Edit | null = null;
  for (const c of diffArrays(base, other)) {
    if (!c.added && !c.removed) {
      if (current) edits.push(current);
      current = null;
      pos += c.count;
      continue;
    }
    current ??= { start: pos, end: pos, lines: [] };
    if (c.removed) {
      current.end += c.count;
      pos += c.count;
    } else current.lines.push(...c.value);
  }
  if (current) edits.push(current);
  return edits;
}

function apply(base: string[], from: number, to: number, edits: Edit[]): string[] {
  const out: string[] = [];
  let pos = from;
  for (const e of edits) {
    out.push(...base.slice(pos, e.start), ...e.lines);
    pos = e.end;
  }
  out.push(...base.slice(pos, to));
  return out;
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export interface MergeResult {
  text: string;
  /** number of conflicting regions (marked with <<<<<<< / ======= / >>>>>>>) */
  conflicts: number;
}

/**
 * Three-way line merge: changes made only on one side are taken, identical changes once,
 * overlapping different changes become a conflict block with both versions.
 */
export function threeWayMerge(base: string, mine: string, theirs: string, labels: { mine: string; theirs: string } = { mine: 'Moja wersja', theirs: 'Wersja zapisana' }): MergeResult {
  const b = splitLines(base);
  const tagged = [...editsOf(b, splitLines(mine)).map((e) => ({ ...e, side: 'mine' as const })), ...editsOf(b, splitLines(theirs)).map((e) => ({ ...e, side: 'theirs' as const }))].sort(
    (x, y) => x.start - y.start || x.end - y.end,
  );
  const out: string[] = [];
  let conflicts = 0;
  let pos = 0;
  let i = 0;
  while (i < tagged.length) {
    // a cluster of edits that overlap or touch (adjacent changes of both sides conflict, as in git)
    const first = tagged[i]!;
    let start = first.start;
    let end = first.end;
    const cluster = [first];
    i++;
    while (i < tagged.length) {
      const e = tagged[i]!;
      if (e.start > end) break;
      cluster.push(e);
      end = Math.max(end, e.end);
      start = Math.min(start, e.start);
      i++;
    }
    out.push(...b.slice(pos, start));
    const mineEdits = cluster.filter((e) => e.side === 'mine');
    const theirEdits = cluster.filter((e) => e.side === 'theirs');
    const mineText = apply(b, start, end, mineEdits);
    const theirText = apply(b, start, end, theirEdits);
    if (!mineEdits.length) out.push(...theirText);
    else if (!theirEdits.length || same(mineText, theirText)) out.push(...mineText);
    else {
      conflicts++;
      out.push(`<<<<<<< ${labels.mine}`, ...mineText, '=======', ...theirText, `>>>>>>> ${labels.theirs}`);
    }
    pos = end;
  }
  out.push(...b.slice(pos));
  return { text: out.length ? `${out.join('\n')}\n` : '', conflicts };
}

/** Does the text still contain conflict markers of `threeWayMerge`? */
export function hasConflictMarkers(text: string): boolean {
  return /^<<<<<<< .*$[\s\S]*?^=======$[\s\S]*?^>>>>>>> .*$/m.test(text);
}
