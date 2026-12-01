import { z } from 'zod';

/**
 * PLQ-521: a file named by a marketplace / plugin manifest (`skill.entry`, `workflow.entry`,
 * `channelTemplate.canvas.entry`, `agent.instructionsFile` …) must stay inside the item's own
 * directory. This is the lexical part of the check; the server also resolves symlinks before it
 * reads or loads the file (`resolveItemFile` in `apps/server/src/core/item-path.ts`).
 */

const WINDOWS_DRIVE_RE = /^[A-Za-z]:/;

/** A relative path inside an item: no `..` segment, not absolute, no backslash, no NUL. */
export function isItemRelativePath(path: string): boolean {
  if (path === '' || path.includes('\0') || path.includes('\\')) return false;
  if (path.startsWith('/') || WINDOWS_DRIVE_RE.test(path)) return false;
  return path.split('/').every((segment) => segment !== '..');
}

export const ITEM_PATH_MESSAGE = 'must be a relative path inside the item (no "..", no absolute path, no backslash)';

export const itemPathSchema = z.string().refine(isItemRelativePath, ITEM_PATH_MESSAGE);
