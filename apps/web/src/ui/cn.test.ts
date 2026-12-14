import { describe, expect, it } from 'vitest';
import { cn } from './cn';

describe('cn', () => {
  it('keeps a text colour next to the custom text-small and text-2xs sizes', () => {
    expect(cn('text-bg', 'text-small')).toBe('text-bg text-small');
    expect(cn('text-on-honey', 'text-2xs')).toBe('text-on-honey text-2xs');
    expect(cn('text-xs', 'text-small')).toBe('text-small');
  });
});
