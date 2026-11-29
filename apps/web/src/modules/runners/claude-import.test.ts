import { describe, expect, it } from 'vitest';
import type { ClaudeCliSession, Device } from '@hive/contracts';
import { importDevices, lastActivity, matchesSession } from './ClaudeImportPage';

const device = (over: Partial<Device>): Device => ({
  id: 'd1',
  orgId: 'o1',
  ownerId: 'u1',
  name: 'MacBook',
  os: 'macOS',
  online: false,
  sharedWith: [],
  createdAt: '2026-11-01T00:00:00.000Z',
  lastSeenAt: null,
  revokedAt: null,
  ...over,
});

const session: ClaudeCliSession = {
  id: '0b5a6a51-6f0e-4a4e-9d2b-3c1f2f6b7a10',
  title: 'Naprawa testów płatności',
  projectPath: '/Users/ewa/sklep',
  gitBranch: 'feat/Płatności',
  lastActivityAt: '2026-11-29T11:55:00.000Z',
  messageCount: 3,
  entrypoint: 'cli',
};

describe('Claude Code import (PLQ-436)', () => {
  it('offers only my own devices, the online ones first', () => {
    const list = importDevices(
      [
        device({ id: 'a', name: 'Zeta', online: false }),
        device({ id: 'b', name: 'Alfa', online: true }),
        device({ id: 'c', ownerId: 'u2', online: true }),
        device({ id: 'd', revokedAt: '2026-11-02T00:00:00.000Z' }),
      ],
      'u1',
    );
    expect(list.map((d) => d.id)).toEqual(['b', 'a']);
  });

  it('finds conversations by title, folder or branch, ignoring case', () => {
    expect(matchesSession(session, '')).toBe(true);
    expect(matchesSession(session, 'PŁATNOŚCI')).toBe(true);
    expect(matchesSession(session, 'sklep')).toBe(true);
    expect(matchesSession(session, 'feat/')).toBe(true);
    expect(matchesSession(session, 'logowanie')).toBe(false);
    expect(matchesSession({ ...session, title: null, gitBranch: null }, 'naprawa')).toBe(false);
  });

  it('says when the conversation was last active', () => {
    const now = Date.parse('2026-11-29T12:00:00.000Z');
    expect(lastActivity(session.lastActivityAt, now)).toBe('5 minut temu');
    expect(lastActivity('2026-11-28T12:00:00.000Z', now)).toBe('wczoraj');
    expect(lastActivity('2026-11-08T12:00:00.000Z', now)).toBe('3 tygodnie temu');
    expect(lastActivity(null, now)).toBe('nieznana data');
    expect(lastActivity('nie-data', now)).toBe('nieznana data');
  });
});
