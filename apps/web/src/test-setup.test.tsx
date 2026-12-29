import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RollingNumber } from '@/ui/RollingNumber';

function Counter() {
  const [value, setValue] = useState(1);
  return (
    <button type="button" onClick={() => setValue(value + 1)}>
      <RollingNumber value={value} />
    </button>
  );
}

describe('the simulated browser', () => {
  it('calls onfinish with the animation as this, as a browser does', async () => {
    const animation = document.body.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1 });
    const seen = await new Promise((resolve) => {
      animation.onfinish = function (this: Animation) {
        resolve(this);
      };
    });
    expect(seen).toBe(animation);
  });

  it('gives back the same onfinish that was set, and lets it be cleared', () => {
    const animation = document.body.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1 });
    const handler = vi.fn();
    animation.onfinish = handler;
    expect(animation.onfinish).toBe(handler);
    animation.onfinish = null;
    animation.finish();
    expect(handler).not.toHaveBeenCalled();
  });

  it('lets an animation of the app run to its end without an uncaught error', async () => {
    render(<Counter />);
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(screen.getByText('2').style.opacity).toBe('1'), { timeout: 3000 });
  });
});
