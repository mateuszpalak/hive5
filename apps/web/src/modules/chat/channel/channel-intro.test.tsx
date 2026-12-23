import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ChannelViewModel } from './channel-view-model';

vi.mock('./ChannelIcon', () => ({ ChannelIcon: () => null }));

const { ChannelIntro } = await import('./ChannelIntro');

it('starts a channel with one line and does not repeat the topic from the header (PLQ-856)', () => {
  const vm = { channel: { name: 'ogólny', topic: 'Rozmowy całego zespołu' }, direct: false, title: 'ogólny', me: 'me' } as unknown as ChannelViewModel;
  render(<ChannelIntro vm={vm} currentTab={undefined} />);
  expect(screen.getByTestId('chat-intro').textContent).toBe('#ogólnyTo początek kanału. Wspomnij @agenta, aby poprosić o pomoc.');
});
