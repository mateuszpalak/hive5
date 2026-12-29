import { clipText, type DocumentChange } from '@hive/contracts';
import { itemForms, listedItems, plainText, tabledItems } from '../evidence/criteria.ts';

const MAX_CHANGES = 100;
const MAX_CHANGE_CHARS = 1000;
const TRACKED = [itemForms('R|FR|NFR|REQ'), itemForms('AC')];

function numberedLines(markdown: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const forms of TRACKED) {
    const listed = listedItems(markdown, forms);
    for (const { id, lines } of listed.length ? listed : tabledItems(markdown, forms)) {
      const key = id.toUpperCase();
      const text = plainText(lines);
      found.set(key, found.has(key) ? `${found.get(key)}\n${text}` : text);
    }
  }
  return found;
}

const sameWords = (a: string, b: string) => a.replace(/\s+/g, ' ') === b.replace(/\s+/g, ' ');
const clip = (text: string) => clipText(text, MAX_CHANGE_CHARS);

export function changesBetween(before: string, after: string): DocumentChange[] {
  const old = numberedLines(before);
  const now = numberedLines(after);
  const changes: DocumentChange[] = [];
  for (const [id, text] of now) {
    const earlier = old.get(id);
    if (earlier === undefined) changes.push({ kind: 'added', id, text: clip(text), before: null });
    else if (!sameWords(earlier, text)) changes.push({ kind: 'changed', id, text: clip(text), before: clip(earlier) });
  }
  for (const [id, text] of old) if (!now.has(id)) changes.push({ kind: 'removed', id, text: clip(text), before: null });
  return changes.slice(0, MAX_CHANGES);
}
