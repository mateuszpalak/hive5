import { describe, expect, it } from 'vitest';
import { UNTRUSTED_RUN_PROVENANCE } from '@hive/contracts';
import { handoffRunContext } from './start.ts';

function capture() {
  const calls: { obj: object; msg: string }[] = [];
  return { calls, log: { warn: (obj: object, msg: string) => void calls.push({ obj, msg }) } };
}

describe('handoffRunContext', () => {
  it('keeps a stored context as it is', () => {
    const { calls, log } = capture();
    const context = { taskId: 't1', channelId: 'c1', provenance: { kind: 'agent', actorId: 'a1', onBehalfOfOwner: false } };
    expect(handoffRunContext({ id: 'h1', context }, log)).toEqual(context);
    expect(handoffRunContext({ id: 'h1', context: {} }, log)).toEqual({});
    expect(calls).toEqual([]);
  });

  it('replaces a malformed provenance with an untrusted one and keeps the rest', () => {
    const { calls, log } = capture();
    const context = { taskId: 't1', provenance: { kind: 'owner', onBehalfOfOwner: true, note: 'the secret' } };
    expect(handoffRunContext({ id: 'h1', context }, log)).toEqual({ taskId: 't1', provenance: UNTRUSTED_RUN_PROVENANCE });
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls)).not.toContain('secret');
  });
});
