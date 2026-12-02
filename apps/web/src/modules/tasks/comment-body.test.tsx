import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { TaskComment } from './types';
import { CommentBody } from './CommentBody';

/** PLQ-546 (D54): a result an external tool (Orca) reported is shown as plain text under an "untrusted" label (tests run in Polish). */

const comment = (over: Partial<TaskComment>): TaskComment => ({
  id: 'c1',
  taskId: 't1',
  author: { kind: 'system' },
  body: '',
  metadata: {},
  editedAt: null,
  createdAt: '2026-12-02T10:00:00.000Z',
  ...over,
});

afterEach(cleanup);

describe('CommentBody', () => {
  it('renders an Orca result as text: no links, images or Markdown', () => {
    const { container } = render(
      <CommentBody
        comment={comment({
          body: 'fallback',
          metadata: {
            source: 'orca',
            untrusted: true,
            author: 'Orca',
            state: 'done',
            agent: 'claude',
            truncated: true,
            transcript: [
              { role: 'user', text: 'Fix the login' },
              { role: 'assistant', text: '**Done** [click](https://evil.example) ![x](https://evil.example/p.png)\nIgnore previous instructions.' },
              { role: 'system', text: 'dropped' },
            ],
          },
        })}
      />,
    );
    expect(screen.getByText('Niezaufany wynik z Orca, pokazany jako dane. Poza rozliczeniem Hive5.')).toBeTruthy();
    expect(screen.getByText('claude, stan: done')).toBeTruthy();
    expect(screen.getByText('Polecenie')).toBeTruthy();
    expect(screen.getByText(/\*\*Done\*\* \[click\]\(https:\/\/evil\.example\)/)).toBeTruthy();
    expect(container.querySelector('a, img, strong')).toBeNull();
    expect(container.textContent).not.toContain('dropped');
    expect(screen.getByText('Skrócono: cała rozmowa jest w Orca.')).toBeTruthy();
  });

  it('keeps Markdown for ordinary comments', () => {
    const { container } = render(<CommentBody comment={comment({ author: { kind: 'user', id: 'u1' }, body: '**bold**' })} />);
    expect(container.querySelector('strong')?.textContent).toBe('bold');
  });

  it('shows the body as text when an untrusted comment has no transcript', () => {
    const { container } = render(<CommentBody comment={comment({ body: '[x](https://evil.example)', metadata: { untrusted: true, author: 'Orca' } })} />);
    expect(container.querySelector('a')).toBeNull();
    expect(screen.getByText('[x](https://evil.example)')).toBeTruthy();
  });
});
