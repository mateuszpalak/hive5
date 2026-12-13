import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const navigate = vi.fn();
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));

const { GuideChatEntry } = await import('./GuideChatEntry');

afterEach(() => {
  cleanup();
  navigate.mockReset();
});

describe('small Guide chat window (PLQ-693)', () => {
  it('opens the conversation with the Guide in place of the entry page', async () => {
    render(<GuideChatEntry open={async () => 'dm-1'} />);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/chat/$channelId', params: { channelId: 'dm-1' }, replace: true }));
  });

  it('says so when there is no Guide', async () => {
    render(<GuideChatEntry open={async () => null} />);
    expect(await screen.findByText('Nie znaleziono Przewodnika')).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
  });
});
