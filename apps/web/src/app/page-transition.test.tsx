import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

const animate = vi.hoisted(() => vi.fn(() => Object.assign(Promise.resolve(), { complete: () => {} })));
vi.mock('motion/react', async (original) => ({ ...(await original<typeof import('motion/react')>()), animate, useReducedMotion: () => false }));

import { sectionOf, useSectionEntrance } from './shell/section-entrance';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

function Page({ pathname }: { pathname: string }) {
  return <main ref={useSectionEntrance(pathname)} />;
}

afterEach(() => {
  cleanup();
  animate.mockClear();
});

describe('page transition', () => {
  it('has one owner: the router starts no view transition on top of the section entrance', () => {
    expect(read('./router.tsx')).not.toMatch(/viewTransition/i);
  });

  it('plays once for a new section and never on the first load or inside a section', () => {
    const { rerender } = render(<Page pathname="/chat/a" />);
    rerender(<Page pathname="/chat/b" />);
    expect(animate).not.toHaveBeenCalled();
    rerender(<Page pathname="/tasks" />);
    expect(animate).toHaveBeenCalledTimes(1);
    rerender(<Page pathname="/tasks/t1" />);
    expect(animate).toHaveBeenCalledTimes(1);
  });

  it('never starts from an empty page', () => {
    const { rerender } = render(<Page pathname="/chat" />);
    rerender(<Page pathname="/tasks" />);
    const [, keyframes] = animate.mock.calls[0] as unknown as [Element, { opacity: number[] }];
    expect(keyframes.opacity[0]).toBeGreaterThanOrEqual(0.5);
  });

  it('names a section by the first part of the path', () => {
    expect(sectionOf('/')).toBe('');
    expect(sectionOf('/agents/runs/r1')).toBe('agents');
  });
});
