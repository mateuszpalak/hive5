import { z } from 'zod';

const WINDOWS_DRIVE_RE = /^[A-Za-z]:/;

export function isItemRelativePath(path: string): boolean {
  if (path === '' || path.includes('\0') || path.includes('\\')) return false;
  if (path.startsWith('/') || WINDOWS_DRIVE_RE.test(path)) return false;
  return path.split('/').every((segment) => segment !== '..');
}

export const ITEM_PATH_MESSAGE = 'must be a relative path inside the item (no "..", no absolute path, no backslash)';

export const itemPathSchema = z.string().refine(isItemRelativePath, ITEM_PATH_MESSAGE);
