import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const STYLES = read('../styles.css');

it('an open fold is never wider than its place, so nothing in it is cut off on a phone (D209)', () => {
  const collapse = STYLES.slice(STYLES.indexOf('@utility motion-collapse'));
  expect(/& > \* \{([^}]*)\}/.exec(collapse)?.[1]).toContain('min-width: 0;');
});
