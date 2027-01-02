import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RowHintMark, rowHint, shortWhen } from './row-hint';
import { tileLabel } from './PinnedAgents';
import type { DirectoryAgent } from './types';

const now = new Date(2027, 0, 2, 12, 0);
const at = (...args: [number, number, number, number, number]) => new Date(...args).toISOString();
const agent = (over: Partial<DirectoryAgent> = {}) => ({ id: 'a', slug: 'a', name: 'Ala', avatar: null, role: '', status: 'idle', ...over }) as DirectoryAgent;

describe('rowHint', () => {
  const message = at(2027, 0, 2, 10, 42);
  const fresh = at(2027, 0, 1, 9, 0);

  it('shows one hint: waiting, then working, then the last message', () => {
    expect(rowHint(agent({ status: 'blocked' }), message, now)).toEqual({ kind: 'waiting' });
    expect(rowHint(agent({ status: 'working' }), message, now)).toEqual({ kind: 'working' });
    expect(rowHint(agent({ createdAt: fresh }), message, now)).toEqual({ kind: 'time', at: message });
    expect(rowHint(null, message, now)).toEqual({ kind: 'time', at: message });
  });

  it('calls an agent new only for a week and only before the first message', () => {
    expect(rowHint(agent({ createdAt: fresh }), null, now)).toEqual({ kind: 'new' });
    expect(rowHint(agent({ createdAt: at(2026, 11, 20, 9, 0) }), null, now)).toBeNull();
    expect(rowHint(agent(), null, now)).toBeNull();
    expect(rowHint(null, null, now)).toBeNull();
  });
});

describe('shortWhen', () => {
  it('gets shorter on detail the older the message is', () => {
    expect(shortWhen(at(2027, 0, 2, 10, 42), now)).toBe('10:42');
    expect(shortWhen(at(2027, 0, 1, 23, 59), now)).toBe('wczoraj');
    expect(shortWhen(at(2026, 11, 29, 9, 0), now)).toBe('29 gru');
    expect(shortWhen(at(2026, 2, 5, 9, 0), now)).toBe('mar 2026');
  });
});

describe('the hint in the menu', () => {
  it('gives only "waiting" a chip', () => {
    render(
      <>
        <RowHintMark hint={{ kind: 'waiting' }} />
        <RowHintMark hint={{ kind: 'working' }} />
      </>,
    );
    expect(screen.getByText('czeka').className).toContain('bg-waiting');
    expect(screen.getByText('pracuje').className).not.toContain('bg-');
  });

  it('is part of the name a screen reader hears, unless a count takes its place', () => {
    expect(tileLabel(agent(), 0, 0, false, '10:42')).toBe('Ala, 10:42');
    expect(tileLabel(agent(), 2, 0, false, '10:42')).not.toContain('10:42');
  });
});
