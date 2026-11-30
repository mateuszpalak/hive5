import { afterEach, describe, expect, it } from 'vitest';
import { setLocalePreference } from '@/lib/i18n';
import { formatBytes, kindLabel } from './attachments/files';
import { typingText } from './components/TypingLine';
import { dayLabel, replyLabel } from './format';
import { formatRemindAt, relativeTime } from './reminders/time';
import { daysLabel, ttlCountdown } from './ttl';
import { jumpLabel, newMessagesLabel } from './unseen';

// PLQ-478: the chat module follows the active language (tests run in Polish by default)
afterEach(() => setLocalePreference('pl'));

describe('chat in English', () => {
  it('labels days, replies and new messages', () => {
    setLocalePreference('en');
    const now = new Date('2026-11-30T12:00:00');
    expect(dayLabel(now.toISOString(), now)).toBe('Today');
    expect(replyLabel(1)).toBe('1 reply');
    expect(newMessagesLabel(3)).toBe('3 new messages');
    expect(jumpLabel({ count: 2, mentionsMe: true, authors: ['Ola'] })).toBe('To the newest: 2 new messages from: Ola, including a mention of you');
    expect(typingText(['Ala', 'Bob'])).toBe('Ala and Bob are typing…');
  });

  it('formats sizes, file kinds, TTL and reminder times', () => {
    setLocalePreference('en');
    expect(formatBytes(2.5 * 1024 * 1024)).toBe('2.5 MB');
    expect(kindLabel({ mimeType: 'image/png', name: 'a.png' })).toBe('PNG image');
    expect(daysLabel(1)).toBe('1 day');
    const now = new Date('2026-11-30T12:00:00Z');
    expect(ttlCountdown({ archivedAt: null, ttlDays: 3, expiresAt: new Date(now.getTime() + 3 * 86_400_000).toISOString() }, now)?.label).toBe('Archived in 3 days');
    expect(relativeTime(new Date(now.getTime() + 5 * 60_000).toISOString(), now)).toBe('in 5 min');
    expect(formatRemindAt(new Date('2026-11-30T14:30:00').toISOString(), new Date('2026-11-30T09:00:00'))).toMatch(/^today 2:30\sPM$/);
  });

  it('keeps the Polish forms', () => {
    setLocalePreference('pl');
    expect(newMessagesLabel(5)).toBe('5 nowych wiadomości');
    expect(daysLabel(2)).toBe('2 dni');
    expect(formatBytes(2.5 * 1024 * 1024)).toBe('2,5 MB');
  });
});
