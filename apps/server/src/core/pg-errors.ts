import { isRecord } from '@hive/contracts';

export const PG_UNIQUE_VIOLATION = '23505';
export const PG_FOREIGN_KEY_VIOLATION = '23503';

export function pgErrorCode(err: unknown): string | null {
  return isRecord(err) && typeof err['code'] === 'string' ? err['code'] : null;
}

export function pgConstraintName(err: unknown): string | null {
  return isRecord(err) && typeof err['constraint_name'] === 'string' ? err['constraint_name'] : null;
}

export const isUniqueViolation = (err: unknown): boolean => pgErrorCode(err) === PG_UNIQUE_VIOLATION;
