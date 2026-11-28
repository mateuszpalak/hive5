import { describe, expect, it } from 'vitest';
import { isLinkOnScreen } from './links';

describe('isLinkOnScreen', () => {
  it('matches the current path, ignoring query, hash and trailing slash', () => {
    expect(isLinkOnScreen('/chat/abc?thread=1', '/chat/abc')).toBe(true);
    expect(isLinkOnScreen('/chat/abc/', '/chat/abc')).toBe(true);
    expect(isLinkOnScreen('/chat/abc#m1', '/chat/abc/')).toBe(true);
    expect(isLinkOnScreen('/chat/abc?message=m1', '/chat/abc?thread=t9')).toBe(true);
  });
  it('does not match other pages or empty links', () => {
    expect(isLinkOnScreen('/chat/abc', '/chat/def')).toBe(false);
    expect(isLinkOnScreen(undefined, '/chat')).toBe(false);
    expect(isLinkOnScreen('/', '/')).toBe(false);
  });
  it('tells the tabs of a private conversation apart (?c=)', () => {
    expect(isLinkOnScreen('/chat/abc?c=t1&message=m1', '/chat/abc?c=t1')).toBe(true);
    expect(isLinkOnScreen('/chat/abc?c=t1&message=m1', '/chat/abc')).toBe(false);
    expect(isLinkOnScreen('/chat/abc?c=t1&message=m1', '/chat/abc?c=t2')).toBe(false);
    // a message of the main tab („Główna”) while another tab is open
    expect(isLinkOnScreen('/chat/abc?message=m1', '/chat/abc?c=t2')).toBe(false);
    expect(isLinkOnScreen('/chat/abc?message=m1#x', '/chat/abc?thread=t1')).toBe(true);
  });
});
