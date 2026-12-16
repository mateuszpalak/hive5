import { describe, expect, it } from 'vitest';
import { httpUrlSchema, isHttpUrl, isOpenableExternalUrl } from './external-url.ts';

describe('external urls', () => {
  it('links are http or https only', () => {
    expect(isHttpUrl('https://example.com/a?b=1')).toBe(true);
    expect(isHttpUrl('http://localhost:3000')).toBe(true);
    for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', ' javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'mailto:a@b.c', 'not a url', '']) {
      expect(isHttpUrl(bad), bad).toBe(false);
      expect(httpUrlSchema.safeParse(bad).success, bad).toBe(false);
    }
  });

  it('the browser opens http, https and mailto only', () => {
    expect(isOpenableExternalUrl('mailto:a@example.com')).toBe(true);
    expect(isOpenableExternalUrl('https://example.com')).toBe(true);
    expect(isOpenableExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isOpenableExternalUrl('vbscript:msgbox(1)')).toBe(false);
  });
});
