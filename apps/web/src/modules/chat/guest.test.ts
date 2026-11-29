import { describe, expect, it } from 'vitest';
import { groupWithGuest, isGuestReply } from './components/GuestNote';

/** An agent @mentioned in a private conversation it is not part of answers as a guest. */
describe('guest replies', () => {
  const agent = { kind: 'agent' as const, id: 'b' };
  it('only agent messages flagged by the server are guest replies', () => {
    expect(isGuestReply({ author: agent, metadata: { guest: true, invitedBy: 'me' } })).toBe(true);
    expect(isGuestReply({ author: agent, metadata: {} })).toBe(false);
    expect(isGuestReply({ author: { kind: 'user', id: 'u' }, metadata: { guest: true } })).toBe(false);
  });
  it('„Utwórz rozmowę grupową”: the conversation’s members plus the guest, without me', () => {
    const members = [
      { kind: 'user' as const, id: 'me' },
      { kind: 'agent' as const, id: 'a' },
    ];
    expect(groupWithGuest(members, 'b', 'me')).toEqual([
      { kind: 'agent', id: 'a' },
      { kind: 'agent', id: 'b' },
    ]);
    // a 1:1 between people
    expect(
      groupWithGuest(
        [
          { kind: 'user', id: 'me' },
          { kind: 'user', id: 'bob' },
        ],
        'b',
        'me',
      ),
    ).toEqual([
      { kind: 'user', id: 'bob' },
      { kind: 'agent', id: 'b' },
    ]);
    expect(groupWithGuest(undefined, 'b', 'me')).toEqual([{ kind: 'agent', id: 'b' }]);
    expect(groupWithGuest([{ kind: 'agent', id: 'b' }], 'b', 'me')).toEqual([{ kind: 'agent', id: 'b' }]);
  });
});
