const TOKEN_RE = /\{\{\s*([a-zA-Z0-9_.$-]+)\s*(?:\|\s*([^}]*?)\s*)?\}\}/g;

export function getPath(value: unknown, path: string): unknown {
  if (path === '' || path === '.') return value;
  let cur: unknown = value;
  for (const seg of path.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(seg);
      cur = Number.isInteger(idx) ? cur[idx] : undefined;
    } else if (typeof cur === 'object') {
      cur = Object.prototype.hasOwnProperty.call(cur, seg) ? (cur as Record<string, unknown>)[seg] : undefined;
    } else {
      return undefined;
    }
  }
  return cur;
}

function stringify(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

export function renderTemplate(template: string, vars: unknown): string {
  return template.replace(TOKEN_RE, (_m, path: string, fallback: string | undefined) => {
    const out = stringify(getPath(vars, path));
    return out === '' && fallback !== undefined ? fallback : out;
  });
}

export function hasTemplate(value: string): boolean {
  TOKEN_RE.lastIndex = 0;
  const found = TOKEN_RE.test(value);
  TOKEN_RE.lastIndex = 0;
  return found;
}

export function renderDeep<T>(value: T, vars: unknown): T {
  if (typeof value === 'string') return renderTemplate(value, vars) as T;
  if (Array.isArray(value)) return value.map((v) => renderDeep(v, vars)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = renderDeep(v, vars);
    return out as T;
  }
  return value;
}
