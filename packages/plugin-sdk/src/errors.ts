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
