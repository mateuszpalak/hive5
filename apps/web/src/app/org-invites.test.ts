import { describe, expect, it } from 'vitest';
import type { OrgInvite } from '@hive/contracts';
import { inviteMessage } from './OrgInvites';

const TOKEN = `hive_invite_${'a'.repeat(43)}`;
const invite: OrgInvite = {
  id: 'i1',
  orgId: 'o1',
  email: 'ala@firma.example',
  role: 'member',
  invitedBy: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  sentAt: '2026-12-01T10:00:00.000Z',
  expiresAt: '2026-12-13T10:00:00.000Z',
  expired: false,
};

describe('inviteMessage (PLQ-477)', () => {
  it('names the server, the deep link and the Google account, without em dashes', () => {
    const text = inviteMessage({ orgName: 'PLQ', invite, serverUrl: 'https://hive.example.com', inviteToken: TOKEN });
    expect(text).toContain(`https://hive.example.com/#invite=${TOKEN}`);
    expect(text).toContain(`hive5://join?server=${encodeURIComponent('https://hive.example.com')}#token=${TOKEN}`);
    expect(text).toContain('ala@firma.example');
    expect(text).toContain('„PLQ”');
    expect(text).not.toContain(String.fromCharCode(0x2014));
  });

  it('promises no password account when an older server sends no token', () => {
    const text = inviteMessage({ orgName: 'PLQ', invite, serverUrl: 'https://hive.example.com' });
    expect(text).not.toContain('#');
    expect(text).toContain('Google');
    expect(text).not.toContain('hasłem');
  });
});
