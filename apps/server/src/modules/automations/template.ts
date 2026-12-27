const TAG_HEAD = /\{\{\s*([a-zA-Z0-9_.$-]+)\s*(?:(\|)|\}\})/y;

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
  let out = '';
  let done = 0;
  let brace = -1;
  for (let open = template.indexOf('{{'); open >= 0; open = template.indexOf('{{', open)) {
    TAG_HEAD.lastIndex = open;
    const head = TAG_HEAD.exec(template);
    let end = TAG_HEAD.lastIndex;
    let fallback = '';
    if (head?.[2]) {
      if (brace < end) brace = template.indexOf('}', end);
      if (brace < 0) break;
      fallback = template.slice(end, brace).trim();
      end = brace + 2;
    }
    if (!head || (head[2] && template[brace + 1] !== '}')) {
      open += 1;
      continue;
    }
    out += template.slice(done, open) + (stringify(getPath(vars, head[1]!)) || fallback);
    done = end;
    open = end;
  }
  return out + template.slice(done);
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
