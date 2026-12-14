import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BEE_HUES } from '@/ui';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), useAgentMood: () => 'idle' }));

const { AVATAR_MAX_LENGTH, AvatarImageError, AvatarPicker, pickAvatarEncoding } = await import('./AvatarPicker');

afterEach(cleanup);

describe('AvatarPicker (D113)', () => {
  it('picks a bee hue, never an emoji, and treats a stored emoji as the automatic hue', () => {
    const onChange = vi.fn();
    render(<AvatarPicker value="🤖" onChange={onChange} name="Ada" seed="ada" />);
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(BEE_HUES.length);
    expect(radios.filter((r) => r.getAttribute('aria-checked') === 'true')).toHaveLength(1);
    expect(screen.queryByText('🤖')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Złoty' }));
    expect(onChange).toHaveBeenCalledWith('bee:3');
    expect(screen.queryByRole('button', { name: 'Usuń obraz' })).toBeNull();
  });

  it('offers to remove an uploaded image and goes back to a bee', () => {
    const onChange = vi.fn();
    render(<AvatarPicker value="data:image/webp;base64,AAAA" onChange={onChange} name="Ada" seed="ada" />);
    expect(screen.getAllByRole('radio').every((r) => r.getAttribute('aria-checked') === 'false')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Usuń obraz' }));
    expect(onChange.mock.calls[0]![0]).toMatch(/^bee:\d$/);
  });

  it('stores the smallest encoding that fits, and refuses an image that never fits', () => {
    const tried: string[] = [];
    const url = pickAvatarEncoding((type, q) => {
      tried.push(`${type}@${q}`);
      return q < 0.6 ? `data:${type};base64,AAAA` : `data:${type};base64,${'A'.repeat(AVATAR_MAX_LENGTH)}`;
    });
    expect(url).toBe('data:image/webp;base64,AAAA');
    expect(tried).toEqual(['image/webp@0.85', 'image/webp@0.7', 'image/webp@0.5']);
    expect(pickAvatarEncoding((type, q) => (type === 'image/webp' ? 'data:image/png;base64,AA' : `data:${type};base64,${q}`))).toBe('data:image/jpeg;base64,0.85');
    expect(() => pickAvatarEncoding(() => `data:image/png;base64,${'A'.repeat(AVATAR_MAX_LENGTH)}`)).toThrow(AvatarImageError);
  });
});
