import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

vi.mock('@/platform', () => ({ platform: { openExternal: vi.fn() } }));

import { Markdown, withEmptyTasks } from './Markdown';

afterEach(cleanup);

describe('Markdown task lists', () => {
  it('renders GFM task items — also empty ones from templates — as checkboxes', () => {
    const { container } = render(<Markdown>{'### Działania\n\n- [ ]\n- [x] Zrobione\n- zwykły punkt'}</Markdown>);
    const boxes = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(boxes).toHaveLength(2);
    expect(boxes[0]!.checked).toBe(false);
    expect(boxes[1]!.checked).toBe(true);
    expect(container.textContent).not.toContain('[ ]');
    expect(container.querySelector('ul.list-none')).toBeTruthy();
  });

  it('leaves code blocks alone', () => {
    expect(withEmptyTasks('```\n- [ ]\n```\n- [ ]')).toBe('```\n- [ ]\n```\n- [ ]  ');
  });
});
