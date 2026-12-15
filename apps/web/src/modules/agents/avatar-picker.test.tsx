import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), useAgentMood: () => 'idle' }));

const { AVATAR_MAX_LENGTH, AvatarImageError, AvatarPicker, pickAvatarEncoding } = await import('./AvatarPicker');

afterEach(cleanup);

describe('AvatarPicker (D113)', () => {
  it('shows the plush bee, never an emoji, and offers only an upload (D122)', () => {
    render(<AvatarPicker value="🤖" onChange={vi.fn()} name="Ada" seed="ada" />);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByText('🤖')).toBeNull();
    expect(document.querySelector('[data-plush-bee]')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Wgraj obraz…' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Usuń obraz' })).toBeNull();
  });

  it('removes an uploaded image and goes back to the plush bee', () => {
    const onChange = vi.fn();
    render(<AvatarPicker value="data:image/webp;base64,AAAA" onChange={onChange} name="Ada" seed="ada" />);
    fireEvent.click(screen.getByRole('button', { name: 'Usuń obraz' }));
    expect(onChange).toHaveBeenCalledWith('');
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
