import type { z } from 'zod';

export interface JsonColumnLog {
  warn(obj: object, msg: string): void;
}

export interface JsonColumnRef {
  log: JsonColumnLog;
  column: string;
  rowId?: string | number | null;
}

interface JsonColumnIssue {
  path: string;
  code: string;
}

const MAX_LOGGED_ISSUES = 5;

function jsonColumnIssues(error: z.ZodError): JsonColumnIssue[] {
  return error.issues.slice(0, MAX_LOGGED_ISSUES).map((issue) => ({
    path: issue.path.map((p) => (typeof p === 'number' ? String(p) : typeof p === 'string' ? p.slice(0, 40) : '?')).join('.'),
    code: issue.code,
  }));
}

function report(ref: JsonColumnRef, issues: JsonColumnIssue[]): void {
  ref.log.warn({ column: ref.column, rowId: ref.rowId ?? null, issues }, 'stored JSON does not match its schema, using a fallback');
}

export function decodeJsonColumn<S extends z.ZodType>(schema: S, raw: unknown, fallback: z.output<S>, ref: JsonColumnRef): z.output<S> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  report(ref, jsonColumnIssues(parsed.error));
  return fallback;
}

export function decodeJsonArray<S extends z.ZodType>(schema: S, raw: unknown, ref: JsonColumnRef): z.output<S>[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    report(ref, [{ path: '', code: 'invalid_type' }]);
    return [];
  }
  const out: z.output<S>[] = [];
  const dropped: JsonColumnIssue[] = [];
  raw.forEach((item: unknown, index) => {
    const parsed = schema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
    else dropped.push({ path: String(index), code: parsed.error.issues[0]?.code ?? 'invalid' });
  });
  if (dropped.length)
    ref.log.warn({ column: ref.column, rowId: ref.rowId ?? null, dropped: dropped.length, issues: dropped.slice(0, MAX_LOGGED_ISSUES) }, 'stored JSON items do not match their schema, dropped');
  return out;
}
