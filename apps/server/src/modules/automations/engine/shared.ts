import type { JsonObject } from '@hive/contracts';
import { clipText } from '@hive/contracts';

export const NO_CHANGES_MARKER = '[[brak-zmian]]';
const NO_CHANGES_RE = /\[\[\s*(brak[\s_-]*zmian|no[\s_-]*updates?|no[\s_-]*changes|silent)\s*\]\]/gi;

export const NO_CHANGES_HINT =
  `\n\n---\nThis task was started by a Hive5 automation. If there is nothing new or worth reporting, ` + `reply with only the marker ${NO_CHANGES_MARKER}; then nobody gets a notification.`;

export function isNoChangesResult(result: string | null | undefined, customMarker?: string): boolean {
  if (!result || !result.trim()) return true;
  if (customMarker && result.trim().toLowerCase().startsWith(customMarker.trim().toLowerCase())) return true;
  NO_CHANGES_RE.lastIndex = 0;
  if (!NO_CHANGES_RE.test(result)) return false;
  const rest = result
    .replace(NO_CHANGES_RE, '')
    .replace(/[\s.!…-]+/g, ' ')
    .trim();
  return rest.length <= 80;
}

const MAX_TEXT = 4000;

export class StepNoChanges extends Error {
  readonly output: JsonObject;
  constructor(output: JsonObject) {
    super('no changes');
    this.output = output;
  }
}

export const truncate = (text: string, max = MAX_TEXT): string => clipText(text, max, { ellipsisAfterMax: true });

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}
