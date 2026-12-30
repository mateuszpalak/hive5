const MAX_LOG_CHARS = 6_000;
const LINES_AFTER_ERROR = 5;
const TIMESTAMP = /^\uFEFF?\d{4}-\d{2}-\d{2}T[\d:.]+Z /gm;
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

const SECRETS: readonly (readonly [RegExp, string])[] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[hidden]'],
  [/\b(?:gh[pousr]_|github_pat_|glpat-|xox[abeprs]-|sk-|sess-|npm_|AIza)[A-Za-z0-9_.-]{12,}/g, '[hidden]'],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[hidden]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_.-]{8,}/g, '[hidden]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9+/_.=-]{8,}/gi, '$1 [hidden]'],
  [/(:\/\/[^\s/:@]*:)[^\s/@]+@/g, '$1[hidden]@'],
  [/((?:password|passwd|secret|token|api[_-]?key|access[_-]?key|credential)[\w-]*["']?\s*[:=]\s*["']?)[^\s"',;]{6,}/gi, '$1[hidden]'],
];

export function withoutSecrets(text: string): string {
  return SECRETS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}

export function failedPart(log: string): string {
  const lines = withoutSecrets(log.replace(TIMESTAMP, '').replace(ANSI, '')).split(/\r?\n/);
  const lastError = lines.findLastIndex((line) => line.includes('##[error]'));
  const end = lastError < 0 ? lines.length : lastError + 1 + LINES_AFTER_ERROR;
  return lines.slice(0, end).join('\n').trim().slice(-MAX_LOG_CHARS);
}
