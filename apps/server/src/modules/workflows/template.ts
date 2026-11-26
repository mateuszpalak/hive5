import { evaluate, toStr } from './expression.ts';

/**
 * `{{variable}}` templating for workflow node configs.
 *
 *   "Przygotuj plan dla: {{task.title}}"
 *   "{{steps.review.result | default: 'brak recenzji'}}"
 *   "{{context.labels | join: ', '}}"
 *
 * Inside the braces any expression from expression.ts is allowed (paths, comparisons, functions),
 * followed by optional filters: default, json, upper, lower, trim, join, truncate.
 * Missing values render as an empty string and are reported in `missing`.
 */

export interface RenderResult {
  text: string;
  /** expressions that resolved to undefined/null (for step logs) */
  missing: string[];
  errors: string[];
}

const TEMPLATE_RE = /\{\{\s*([\s\S]+?)\s*\}\}/g;

function splitFilters(src: string): { expr: string; filters: { name: string; arg: string | null }[] } {
  // split on top-level `|` that is not part of `||` and not inside quotes
  const parts: string[] = [];
  let cur = '';
  let quote: string | null = null;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quote) {
      cur += ch;
      if (ch === '\\') {
        cur += src[++i] ?? '';
      } else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '|' && src[i + 1] !== '|' && src[i - 1] !== '|') {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  const [expr, ...rest] = parts.map((p) => p.trim());
  return {
    expr: expr ?? '',
    filters: rest.map((f) => {
      const idx = f.indexOf(':');
      if (idx < 0) return { name: f.trim(), arg: null };
      return { name: f.slice(0, idx).trim(), arg: unquote(f.slice(idx + 1).trim()) };
    }),
  };
}

function unquote(s: string): string {
  if (s.length >= 2 && (s[0] === '"' || s[0] === "'") && s.at(-1) === s[0]) return s.slice(1, -1);
  return s;
}

function applyFilters(value: unknown, filters: { name: string; arg: string | null }[]): unknown {
  let v = value;
  for (const f of filters) {
    switch (f.name) {
      case 'default':
        if (v === undefined || v === null || v === '') v = f.arg ?? '';
        break;
      case 'json':
        v = JSON.stringify(v ?? null, null, 2);
        break;
      case 'upper':
        v = toStr(v).toUpperCase();
        break;
      case 'lower':
        v = toStr(v).toLowerCase();
        break;
      case 'trim':
        v = toStr(v).trim();
        break;
      case 'join':
        v = Array.isArray(v) ? v.map(toStr).join(f.arg ?? ', ') : v;
        break;
      case 'truncate': {
        const n = Number(f.arg ?? 200);
        const s = toStr(v);
        v = s.length > n ? `${s.slice(0, n)}…` : s;
        break;
      }
      default:
        throw new Error(`Nieznany filtr „${f.name}”`);
    }
  }
  return v;
}

function evalPiece(src: string, scope: Record<string, unknown>): unknown {
  const { expr, filters } = splitFilters(src);
  return applyFilters(evaluate(expr, scope), filters);
}

/** Render every `{{…}}` in a string. Never throws — problems are reported in the result. */
export function renderTemplate(template: string, scope: Record<string, unknown>): RenderResult {
  const missing: string[] = [];
  const errors: string[] = [];
  const text = template.replace(TEMPLATE_RE, (_m, src: string) => {
    try {
      const v = evalPiece(src, scope);
      if (v === undefined || v === null) {
        missing.push(src.trim());
        return '';
      }
      return toStr(v);
    } catch (err) {
      errors.push(`{{${src.trim()}}}: ${err instanceof Error ? err.message : String(err)}`);
      return '';
    }
  });
  return { text, missing, errors };
}

/** Shorthand returning only the text. */
export function render(template: string, scope: Record<string, unknown>): string {
  return renderTemplate(template, scope).text;
}

/**
 * Deep-render all strings in a JSON-like value. A string that is exactly one `{{expr}}` keeps the
 * raw value type (numbers, objects, arrays) instead of being stringified.
 */
export function renderDeep(value: unknown, scope: Record<string, unknown>, report?: { missing: string[]; errors: string[] }): unknown {
  if (typeof value === 'string') {
    const whole = /^\{\{\s*([\s\S]+?)\s*\}\}$/.exec(value);
    if (whole && !whole[1]!.includes('}}')) {
      try {
        const v = evalPiece(whole[1]!, scope);
        if (v === undefined || v === null) report?.missing.push(whole[1]!.trim());
        return v ?? '';
      } catch (err) {
        report?.errors.push(`${value}: ${err instanceof Error ? err.message : String(err)}`);
        return '';
      }
    }
    const r = renderTemplate(value, scope);
    report?.missing.push(...r.missing);
    report?.errors.push(...r.errors);
    return r.text;
  }
  if (Array.isArray(value)) return value.map((v) => renderDeep(v, scope, report));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = renderDeep(v, scope, report);
    return out;
  }
  return value;
}

/** Variable paths referenced by a template (for the editor's hints). */
export function templateVariables(template: string): string[] {
  const out = new Set<string>();
  for (const m of template.matchAll(TEMPLATE_RE)) out.add(splitFilters(m[1]!).expr);
  return [...out];
}
