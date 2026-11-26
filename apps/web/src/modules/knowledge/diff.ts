/** Line-based diff (LCS) for version history. Pure and unit tested. */

export type DiffLine = { kind: 'same' | 'add' | 'del'; text: string; oldNo: number | null; newNo: number | null };

const MAX_CELLS = 4_000_000;

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: DiffLine[] = [];
  for (let i = 0; i < start; i++) out.push({ kind: 'same', text: a[i]!, oldNo: i + 1, newNo: i + 1 });

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;
  if (n * m > MAX_CELLS) {
    midA.forEach((text, i) => out.push({ kind: 'del', text, oldNo: start + i + 1, newNo: null }));
    midB.forEach((text, j) => out.push({ kind: 'add', text, oldNo: null, newNo: start + j + 1 }));
  } else {
    // lcs[i][j] = LCS length of midA[i..] and midB[j..]
    const w = m + 1;
    const lcs = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * w + j] = midA[i] === midB[j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        out.push({ kind: 'same', text: midA[i]!, oldNo: start + i + 1, newNo: start + j + 1 });
        i++;
        j++;
      } else if (i < n && (j >= m || lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!)) {
        // deletions first, so a replaced line reads "- old / + new"
        out.push({ kind: 'del', text: midA[i]!, oldNo: start + i + 1, newNo: null });
        i++;
      } else {
        out.push({ kind: 'add', text: midB[j]!, oldNo: null, newNo: start + j + 1 });
        j++;
      }
    }
  }
  const tailOffsetB = endB - endA;
  for (let i = endA; i < a.length; i++) out.push({ kind: 'same', text: a[i]!, oldNo: i + 1, newNo: i + tailOffsetB + 1 });
  return out;
}

export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.kind === 'add') added++;
    else if (l.kind === 'del') removed++;
  }
  return { added, removed };
}

export type DiffBlock = { kind: 'lines'; lines: DiffLine[] } | { kind: 'skip'; count: number; lines: DiffLine[] };

/** Collapse long runs of unchanged lines, keeping `context` lines around changes. */
export function collapseDiff(lines: DiffLine[], context = 3): DiffBlock[] {
  const blocks: DiffBlock[] = [];
  let buf: DiffLine[] = [];
  const flush = () => {
    if (buf.length) blocks.push({ kind: 'lines', lines: buf });
    buf = [];
  };
  let i = 0;
  while (i < lines.length) {
    if (lines[i]!.kind !== 'same') {
      buf.push(lines[i]!);
      i++;
      continue;
    }
    let j = i;
    while (j < lines.length && lines[j]!.kind === 'same') j++;
    const run = lines.slice(i, j);
    const head = i === 0 ? 0 : context;
    const tail = j === lines.length ? 0 : context;
    if (run.length > head + tail + 1) {
      buf.push(...run.slice(0, head));
      flush();
      blocks.push({ kind: 'skip', count: run.length - head - tail, lines: run.slice(head, run.length - tail) });
      buf.push(...run.slice(run.length - tail));
    } else {
      buf.push(...run);
    }
    i = j;
  }
  flush();
  return blocks;
}

/** Split a search snippet with **highlights** into segments. */
export function highlightSegments(snippet: string): { text: string; hit: boolean }[] {
  const parts = snippet.split('**');
  return parts.map((text, i) => ({ text, hit: i % 2 === 1 })).filter((p) => p.text.length > 0);
}

/** Parse "a, b #c" into tags (client-side mirror of the server normalisation). */
export function parseTags(input: string): string[] {
  const out: string[] = [];
  for (const raw of input.split(/[,\n]/)) {
    const tag = raw.trim().replace(/^#+/, '').toLowerCase().replace(/\s+/g, '-').slice(0, 40);
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out.slice(0, 20);
}
