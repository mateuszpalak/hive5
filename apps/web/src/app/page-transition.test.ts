import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// A view-transition-name makes its element a stacking context. A permanent one on <main> trapped the
// pages' full-screen phone panels (`fixed inset-0 z-*`: the open task, a chat thread, the channel
// canvas) inside it, so the bottom navigation painted over their last rows and actions.

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const SHELL = read('./Shell.tsx');
const STYLES = read('../styles.css');

/** every CSS rule (selector + body) that sets a view-transition-name */
function namingRules(css: string): { selector: string; value: string }[] {
  const out: { selector: string; value: string }[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decl = /view-transition-name:\s*([^;]+);/.exec(m[2] ?? '');
    if (decl) out.push({ selector: (m[1] ?? '').trim(), value: (decl[1] ?? '').trim() });
  }
  return out;
}

describe('route transition vs full-screen phone panels', () => {
  it('<main> carries no permanent view-transition-name', () => {
    const main = /<main\b[^>]*id="main"[^>]*>/.exec(SHELL)?.[0];
    expect(main).toBeDefined();
    expect(main).not.toMatch(/view-transition-name/);
  });

  it('names the page `hive-page` only while a view transition is active', () => {
    const rules = namingRules(STYLES).filter((r) => r.value === 'hive-page');
    expect(rules).toHaveLength(1);
    expect(rules[0]?.selector).toMatch(/:active-view-transition\s+#main$/);
  });
});
