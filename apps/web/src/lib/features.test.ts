import { describe, expect, it } from 'vitest';
import type { PreviewFeatureState } from '@hive/contracts';
import { isFeatureOn } from './features';

const f = (id: string, enabled: boolean): PreviewFeatureState => ({ id, name: id, description: '', platforms: ['web'], default: false, orgEnabled: true, userEnabled: null, enabled });

describe('preview features (web)', () => {
  it('treats unknown and disabled features as off', () => {
    const list = [f('inbox', true), f('channel-canvas', false)];
    expect(isFeatureOn(list, 'inbox')).toBe(true);
    expect(isFeatureOn(list, 'channel-canvas')).toBe(false);
    expect(isFeatureOn(list, 'nope')).toBe(false);
    expect(isFeatureOn([], 'inbox')).toBe(false);
  });
});
