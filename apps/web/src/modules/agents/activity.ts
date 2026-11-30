import type { AgentActivityRow } from '@hive/contracts';
import { countOf } from './format';

/**
 * PLAN §15.1 p.13 — readable activity: consecutive reads / searches are folded into one line
 * ("Read 6 files"), failures are never folded, rows update in place by id.
 */

export type ActivityItem =
  { kind: 'row'; key: string; row: AgentActivityRow } | { kind: 'group'; key: string; collapsedKind: 'read' | 'search'; rows: AgentActivityRow[]; summary: string; running: boolean };

export function groupSummary(kind: 'read' | 'search', rows: readonly AgentActivityRow[]): string {
  if (kind === 'search') return `Szukał ${countOf(rows.length, 'raz', 'razy', 'razy')}`;
  const files = rows.every((r) => r.object && !r.object.endsWith('/') && !/^(dokument|zadanie|pamięć|zdalni|(knowledge document|task|memory|channel document|remote agents)(?=$|[: ]))/.test(r.object));
  return files ? `Przeczytał ${countOf(rows.length, 'plik', 'pliki', 'plików')}` : `Przeczytał ${countOf(rows.length, 'element', 'elementy', 'elementów')}`;
}

export function foldActivity(rows: readonly AgentActivityRow[]): ActivityItem[] {
  const out: ActivityItem[] = [];
  let run: AgentActivityRow[] = [];
  const flush = () => {
    if (run.length >= 2) {
      const kind = run[0]!.collapsedKind as 'read' | 'search';
      out.push({ kind: 'group', key: `g:${run[0]!.id}`, collapsedKind: kind, rows: run, summary: groupSummary(kind, run), running: run.some((r) => r.status === 'running') });
    } else if (run.length === 1) out.push({ kind: 'row', key: run[0]!.id, row: run[0]! });
    run = [];
  };
  for (const row of rows) {
    const foldable = row.collapsedKind !== null && row.status !== 'error';
    if (foldable && run.length && run[0]!.collapsedKind === row.collapsedKind) {
      run.push(row);
      continue;
    }
    flush();
    if (foldable) run.push(row);
    else out.push({ kind: 'row', key: row.id, row });
  }
  flush();
  return out;
}

/** Fetched rows + live updates (`agent.activity.row`): live rows replace fetched ones by id, new ones are appended. */
export function mergeActivity(fetched: readonly AgentActivityRow[], live: ReadonlyMap<string, AgentActivityRow>): AgentActivityRow[] {
  const seen = new Set<string>();
  const out = fetched.map((r) => {
    seen.add(r.id);
    return live.get(r.id) ?? r;
  });
  for (const [id, r] of live) if (!seen.has(id)) out.push(r);
  return approvalsFirst(out);
}

/** A permission row (`asked`, or `allowed` by a rule) goes right before the tool row it is about (live rows arrive after it). */
export function approvalsFirst(rows: AgentActivityRow[]): AgentActivityRow[] {
  const out = rows.slice();
  for (const r of rows) {
    const target = r.verb === 'asked' || r.verb === 'allowed' ? r.detail?.forRowId : undefined;
    if (!target) continue;
    const from = out.indexOf(r);
    const to = out.findIndex((x) => x.id === target);
    if (to < 0 || from < to) continue;
    out.splice(from, 1);
    out.splice(to, 0, r);
  }
  return out;
}

export function activityCounts(rows: readonly AgentActivityRow[]): { errors: number; edits: number } {
  return { errors: rows.filter((r) => r.status === 'error').length, edits: rows.filter((r) => r.verb === 'edited' || r.verb === 'created').length };
}
