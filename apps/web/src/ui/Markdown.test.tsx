import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/platform', () => ({ platform: { openExternal: vi.fn() } }));

import { platform } from '@/platform';
import { Markdown, withEmptyTasks } from './Markdown';
import { uiMessages } from './messages';

afterEach(cleanup);

describe('Markdown task lists', () => {
  it('renders GFM task items (also empty ones from templates) as checkboxes', () => {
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

describe('Markdown images', () => {
  it.each([
    ['another host', '![plan](https://attacker.example/p?d=1)', 'https://attacker.example/p?d=1'],
    ['a host without a scheme', '![plan](//attacker.example/p)', `${window.location.protocol}//attacker.example/p`],
    ['a reference', '![plan][ref]\n\n[ref]: https://attacker.example/p', 'https://attacker.example/p'],
  ])('shows an image from %s as a link and loads nothing', (_case, source, href) => {
    const { container } = render(<Markdown>{source}</Markdown>);
    expect(container.querySelector('img')).toBeNull();
    const link = screen.getByRole('link', { name: uiMessages.t('markdown.externalImageNamed', { name: 'plan', host: 'attacker.example' }) });
    expect(link.getAttribute('href')).toBe(href);
    fireEvent.click(link);
    expect(platform.openExternal).toHaveBeenLastCalledWith(href);
  });

  it('keeps an image that already sits in a link as the text of that link', () => {
    const { container } = render(<Markdown>{'[![](https://attacker.example/p)](https://docs.example/)'}</Markdown>);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelectorAll('a')).toHaveLength(1);
    expect(screen.getByRole('link', { name: uiMessages.t('markdown.externalImage', { host: 'attacker.example' }) }).getAttribute('href')).toBe('https://docs.example/');
  });

  it('still shows images of this server', () => {
    const { container } = render(<Markdown>{'![plan](/api/chat/attachments/1/plan.png)'}</Markdown>);
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/api/chat/attachments/1/plan.png');
  });
});
