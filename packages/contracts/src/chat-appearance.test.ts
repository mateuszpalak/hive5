import { describe, expect, it } from 'vitest';
import { CHAT_APPEARANCE_DEFAULTS, chatAppearanceOf } from './chat-appearance.ts';

describe('chatAppearanceOf', () => {
  it('defaults to flat, M, comfortable, no wallpaper', () => {
    expect(chatAppearanceOf(undefined)).toEqual(CHAT_APPEARANCE_DEFAULTS);
    expect(chatAppearanceOf({})).toEqual({ layout: 'flat', textSize: 'm', density: 'comfortable', wallpaper: 'none' });
  });

  it('keeps valid values and replaces unknown ones one by one', () => {
    expect(chatAppearanceOf({ chatAppearance: { layout: 'bubbles', textSize: 'xl' as never, density: 'compact', wallpaper: 'meadow' } })).toEqual({
      layout: 'bubbles',
      textSize: 'm',
      density: 'compact',
      wallpaper: 'meadow',
    });
  });

  it('ignores a stored value that is not an object', () => {
    expect(chatAppearanceOf({ chatAppearance: 'bubbles' as never })).toEqual(CHAT_APPEARANCE_DEFAULTS);
  });
});
