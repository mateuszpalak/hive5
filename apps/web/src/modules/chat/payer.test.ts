import { describe, expect, it } from 'vitest';
import { messagePayerId } from './components/MessageItem';

/** PLQ-414: "on the limit of: …" on agent messages. */
describe('messagePayerId', () => {
  const agent = { kind: 'agent' as const, id: 'agent-1' };
  it('uses the payer, then the handoff executor; refusals and older messages have none', () => {
    expect(messagePayerId({ author: agent, metadata: { payerId: 'u1', actingUserId: 'u2' } })).toBe('u1');
    expect(messagePayerId({ author: agent, metadata: { executorId: 'u3', actingUserId: 'u2' } })).toBe('u3');
    expect(messagePayerId({ author: agent, metadata: { actingUserId: 'u2' } })).toBeNull();
    expect(messagePayerId({ author: agent, metadata: {} })).toBeNull();
  });
  it('people and system messages have no payer', () => {
    expect(messagePayerId({ author: { kind: 'user', id: 'u1' }, metadata: { payerId: 'u1' } })).toBeNull();
    expect(messagePayerId({ author: { kind: 'system' }, metadata: { payerId: 'u1' } })).toBeNull();
  });
});
