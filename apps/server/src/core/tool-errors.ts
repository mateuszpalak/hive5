import { DeviceRequestError, HttpError, RequestValidationError, ServiceUnavailableError } from './errors.ts';
import type { Logger } from './logger.ts';

export const TOOL_UNAVAILABLE_TEXT = 'This feature is temporarily unavailable (the module is not running).';
export const TOOL_SERVER_ERROR_TEXT = 'Server error: the tool failed and the error was logged for the administrators.';

const issuesText = (err: RequestValidationError): string => err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');

export function toolErrorText(err: unknown, log: Logger, fields: { tool: string }): string {
  if (err instanceof HttpError || err instanceof DeviceRequestError) return err.message;
  if (err instanceof ServiceUnavailableError) return TOOL_UNAVAILABLE_TEXT;
  if (err instanceof RequestValidationError) return `Invalid data: ${issuesText(err)}`;
  log.error({ err, ...fields }, 'agent tool failed');
  return TOOL_SERVER_ERROR_TEXT;
}
