export const PROVIDER_ERROR_CODES = [
  'limits_unavailable',
  'cli_missing',
  'no_link',
  'bad_code',
  'not_waiting',
  'expired',
  'refused',
  'not_saved',
  'start_failed',
  'no_login',
  'not_confirmed',
  'failed',
] as const;

export type ProviderErrorCode = (typeof PROVIDER_ERROR_CODES)[number];

export class ProviderError extends Error {
  override name = 'ProviderError';
  readonly code: ProviderErrorCode;
  constructor(code: ProviderErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

const QUOTED_PATH_RE = /(['"])(?:\/(?![/\s])|[A-Za-z]:\\)[^'"\n]+\1/g;
const ABSOLUTE_PATH_RE = /(^|[\s'"(=:,])(?:\/(?![/\s])|[A-Za-z]:\\)[^\s'"]+/g;
const EMAIL_RE = /[\w.+-]{1,64}@[\w-]{1,63}\.[\w.-]{1,253}/g;
const SAFE_TEXT_INPUT_FACTOR = 4;

export function withoutAbsolutePaths(text: string): string {
  return text.replace(QUOTED_PATH_RE, (_match, quote: string) => `${quote}<path>${quote}`).replace(ABSOLUTE_PATH_RE, (_match, lead: string) => `${lead}<path>`);
}

export function redactSecrets(text: string): string {
  return text
    .replace(/(?:sk-|sess-|eyJ)[A-Za-z0-9._-]{12,}/g, '[hidden]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [hidden]')
    .replace(EMAIL_RE, '[e-mail]');
}

export function safeErrorText(err: unknown, maxChars: number): string {
  const raw = (err instanceof Error ? err.message : String(err)).slice(0, maxChars * SAFE_TEXT_INPUT_FACTOR);
  return withoutAbsolutePaths(redactSecrets(raw)).slice(0, maxChars);
}
