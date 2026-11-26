import { describe, expect, it } from 'vitest';
import { isLinkOnScreen } from './links';

describe('isLinkOnScreen', () => {
  it('matches the current path, ignoring query, hash and trailing slash', () => {
    expect(isLinkOnScreen('/chat/abc?thread=1', '/chat/abc')).toBe(true);
    expect(isLinkOnScreen('/chat/abc/', '/chat/abc')).toBe(true);
    expect(isLinkOnScreen('/chat/abc#m1', '/chat/abc/')).toBe(true);
  });
  it('does not match other pages or empty links', () => {
    expect(isLinkOnScreen('/chat/abc', '/chat/def')).toBe(false);
    expect(isLinkOnScreen(undefined, '/chat')).toBe(false);
    expect(isLinkOnScreen('/', '/')).toBe(false);
  });
});
