import { describe, expect, it } from 'vitest';
import { cn } from './cn';

describe('cn', () => {
  it('keeps a text colour next to the custom text-small and text-2xs sizes', () => {
    expect(cn('text-bg', 'text-small')).toBe('text-bg text-small');
    expect(cn('text-on-honey', 'text-2xs')).toBe('text-on-honey text-2xs');
    expect(cn('text-xs', 'text-small')).toBe('text-small');
  });

  it('lets a later control height win over the xl size (PLQ-725)', () => {
    expect(cn('h-control-xl px-4', 'h-control-field')).toBe('px-4 h-control-field');
    expect(cn('h-control-md', 'h-control-xl')).toBe('h-control-xl');
  });
});
