import { describe, expect, it } from 'vitest';
import { inviteMessage } from './OrgInvites';

describe('inviteMessage (PLQ-477)', () => {
  it('names the server, the deep link and the Google account, without em dashes', () => {
    const text = inviteMessage({ orgName: 'PLQ', email: 'ala@firma.example', serverUrl: 'https://hive.example.com', expiresAt: '2026-12-13T10:00:00.000Z' });
    expect(text).toContain('https://hive.example.com');
    expect(text).toContain(`hive5://join?server=${encodeURIComponent('https://hive.example.com')}`);
    expect(text).toContain('ala@firma.example');
    expect(text).toContain('„PLQ”');
    expect(text).not.toContain(String.fromCharCode(0x2014));
  });
});
