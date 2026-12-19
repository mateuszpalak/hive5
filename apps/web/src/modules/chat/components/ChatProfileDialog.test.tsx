import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const AgentSlot = vi.hoisted(() => (props: { agentId: string; canMessage?: boolean }) => <p>{`slot ${props.agentId} ${String(props.canMessage)}`}</p>);
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  PersonProfileCard: () => null,
  slotEntries: () => [{ component: AgentSlot }],
}));

import { ChatProfileView } from './ChatProfileDialog';

afterEach(cleanup);

describe('ChatProfileView agent actions (PLQ-793)', () => {
  it('offers a message in a channel', () => {
    render(<ChatProfileView target={{ kind: 'agent', id: 'a-bee' }} />);
    expect(screen.getByText('slot a-bee true')).toBeTruthy();
  });

  it('hides the message action in the DM with the same agent', () => {
    render(<ChatProfileView target={{ kind: 'agent', id: 'a-bee' }} dmAgentId="a-bee" />);
    expect(screen.getByText('slot a-bee false')).toBeTruthy();
  });

  it('keeps the message action for another agent mentioned in a DM', () => {
    render(<ChatProfileView target={{ kind: 'agent', id: 'a-other' }} dmAgentId="a-bee" />);
    expect(screen.getByText('slot a-other true')).toBeTruthy();
  });
});
