import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { useOwnPhoneHeader, usePhoneChromeHidden } from './phone-chrome';

function Chrome() {
  return <p>{usePhoneChromeHidden() ? 'hidden' : 'shown'}</p>;
}

function Conversation({ on = true }: { on?: boolean }) {
  useOwnPhoneHeader(on);
  return null;
}

describe('phone chrome (PLQ-720)', () => {
  afterEach(cleanup);

  it('hides the phone top bar and bottom navigation while a conversation draws its own header', () => {
    const { rerender } = render(
      <>
        <Chrome />
        <Conversation />
      </>,
    );
    expect(screen.getByText('hidden')).toBeTruthy();
    rerender(
      <>
        <Chrome />
        <Conversation on={false} />
      </>,
    );
    expect(screen.getByText('shown')).toBeTruthy();
    rerender(<Chrome />);
    expect(screen.getByText('shown')).toBeTruthy();
  });
});
