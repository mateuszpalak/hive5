import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { DashboardDecision } from '@hive/contracts';

const SAID_MS = 1100;
const FOLD_MS = 250;

export interface DecidedRow {
  decision: DashboardDecision;
  at: number;
  said: string;
  folding: boolean;
}

export interface WaitingRow {
  decision: DashboardDecision;
  decided: DecidedRow | null;
}

export function withDecidedRows(waiting: readonly DashboardDecision[], decided: ReadonlyMap<string, DecidedRow>): WaitingRow[] {
  const rows: WaitingRow[] = waiting.filter((d) => !decided.has(d.key)).map((decision) => ({ decision, decided: null }));
  for (const row of [...decided.values()].sort((a, b) => a.at - b.at)) rows.splice(row.at, 0, { decision: row.decision, decided: row });
  return rows;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function useDecidedRows(waiting: readonly DashboardDecision[]) {
  const qc = useQueryClient();
  const [decided, setDecided] = useState<ReadonlyMap<string, DecidedRow>>(new Map());
  const rows = withDecidedRows(waiting, decided);
  const shown = useRef(rows);
  shown.current = rows;

  const change = (key: string, next: (row: DecidedRow | undefined) => DecidedRow | null) =>
    setDecided((all) => {
      const copy = new Map(all);
      const row = next(copy.get(key));
      if (row) copy.set(key, row);
      else copy.delete(key);
      return copy;
    });

  const confirm = async (decision: DashboardDecision, said: string) => {
    const at = Math.max(
      0,
      shown.current.findIndex((r) => r.decision.key === decision.key),
    );
    change(decision.key, () => ({ decision, at, said, folding: false }));
    await Promise.all([qc.invalidateQueries({ queryKey: ['dashboard'] }), pause(SAID_MS)]);
    change(decision.key, (row) => (row ? { ...row, folding: true } : null));
    await pause(FOLD_MS);
    change(decision.key, () => null);
  };

  return { rows, waitingCount: rows.filter((r) => !r.decided).length, confirm };
}
