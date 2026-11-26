import { describe, expect, it } from 'vitest';
import { navItems, sidebarSections, webModules } from './modules';

describe('web module registry', () => {
  it('discovers modules with unique ids, nav paths and sidebar sections', () => {
    expect(webModules.length).toBeGreaterThan(0);
    const ids = webModules.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    const paths = navItems.map((n) => n.to);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths.every((p) => p.startsWith('/'))).toBe(true);
    const sections = sidebarSections.map((s) => s.id);
    expect(new Set(sections).size).toBe(sections.length);
  });
});
