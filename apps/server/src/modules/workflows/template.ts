import { evaluate, toStr, type MatchText } from './expression.ts';

export interface RenderResult {
  text: string;
  missing: string[];
  errors: string[];
}

const MIN_TAG_BODY = 1;

function replaceTags(template: string, replace: (body: string) => string): string {
  let out = '';
  let done = 0;
  for (;;) {
    const open = template.indexOf('{{', done);
    const close = open < 0 ? -1 : template.indexOf('}}', open + 2 + MIN_TAG_BODY);
    if (close < 0) return out + template.slice(done);
    out += template.slice(done, open) + replace(template.slice(open + 2, close).trim());
    done = close + 2;
  }
}

function wholeTag(value: string): string | null {
  if (!value.startsWith('{{') || !value.endsWith('}}') || value.length < 4 + MIN_TAG_BODY) return null;
  const body = value.slice(2, -2).trim();
  return body.includes('}}') ? null : body;
}

function splitFilters(src: string): { expr: string; filters: { name: string; arg: string | null }[] } {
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
        throw new Error(`Unknown filter "${f.name}"`);
    }
  }
  return v;
}

function evalPiece(src: string, scope: Record<string, unknown>, match?: MatchText): unknown {
  const { expr, filters } = splitFilters(src);
  return applyFilters(evaluate(expr, scope, match), filters);
}

export function renderTemplate(template: string, scope: Record<string, unknown>, match?: MatchText): RenderResult {
  const missing: string[] = [];
  const errors: string[] = [];
  const text = replaceTags(template, (src) => {
    try {
      const v = evalPiece(src, scope, match);
      if (v === undefined || v === null) {
        missing.push(src);
        return '';
      }
      return toStr(v);
    } catch (err) {
      errors.push(`{{${src}}}: ${err instanceof Error ? err.message : String(err)}`);
      return '';
    }
  });
  return { text, missing, errors };
}

export function render(template: string, scope: Record<string, unknown>): string {
  return renderTemplate(template, scope).text;
}

export function renderDeep(value: unknown, scope: Record<string, unknown>, report?: { missing: string[]; errors: string[] }, match?: MatchText): unknown {
  if (typeof value === 'string') {
    const whole = wholeTag(value);
    if (whole !== null) {
      try {
        const v = evalPiece(whole, scope, match);
        if (v === undefined || v === null) report?.missing.push(whole);
        return v ?? '';
      } catch (err) {
        report?.errors.push(`${value}: ${err instanceof Error ? err.message : String(err)}`);
        return '';
      }
    }
    const r = renderTemplate(value, scope, match);
    report?.missing.push(...r.missing);
    report?.errors.push(...r.errors);
    return r.text;
  }
  if (Array.isArray(value)) return value.map((v) => renderDeep(v, scope, report, match));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = renderDeep(v, scope, report, match);
    return out;
  }
  return value;
}

export function templateVariables(template: string): string[] {
  const out = new Set<string>();
  replaceTags(template, (src) => {
    out.add(splitFilters(src).expr);
    return '';
  });
  return [...out];
}
