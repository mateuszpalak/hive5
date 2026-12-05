import { describe, expect, it } from 'vitest';
import { CHAT_APPEARANCE_DEFAULTS, CHAT_APPEARANCE_VERSION, chatAppearanceOf } from './chat-appearance.ts';

describe('chatAppearanceOf', () => {
  it('defaults to bubbles, M, comfortable, no wallpaper', () => {
    expect(chatAppearanceOf(undefined)).toEqual(CHAT_APPEARANCE_DEFAULTS);
    expect(chatAppearanceOf({})).toEqual({ layout: 'bubbles', textSize: 'm', density: 'comfortable', wallpaper: 'none' });
  });

  it('keeps valid values and replaces unknown ones one by one', () => {
    expect(chatAppearanceOf({ chatAppearance: { layout: 'flat', textSize: 'xl' as never, density: 'compact', wallpaper: 'meadow' } })).toEqual({
      layout: 'flat',
      textSize: 'm',
      density: 'compact',
      wallpaper: 'meadow',
    });
  });

  it('reads the look without the stored version marker (D72)', () => {
    expect(chatAppearanceOf({ chatAppearance: { layout: 'flat', version: CHAT_APPEARANCE_VERSION } })).toEqual({ ...CHAT_APPEARANCE_DEFAULTS, layout: 'flat' });
  });

  it('ignores a stored value that is not an object', () => {
    expect(chatAppearanceOf({ chatAppearance: 'bubbles' as never })).toEqual(CHAT_APPEARANCE_DEFAULTS);
  });
});
