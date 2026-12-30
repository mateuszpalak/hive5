import { describe, expect, it } from 'vitest';
import { NO_DEVICE_MARK, NO_RUNNER_MARK, parsePayerBlock, payerBlockFix } from './payer.ts';

describe('what unblocks a payer', () => {
  it.each([
    ['no_account', 'Bob has no connected Claude account', 'connect_account'],
    ['limit', 'The Claude account usage limit is used up', 'free_limit'],
    ['no_runner', `${NO_DEVICE_MARK}: add one. ${NO_RUNNER_MARK}.`, 'add_device'],
    ['no_runner', `None of your devices came online. ${NO_RUNNER_MARK}.`, 'check_devices'],
    ['no_runner', null, 'check_devices'],
  ] as const)('%s with "%s" needs %s', (reason, error, fix) => {
    expect(payerBlockFix(reason, error)).toBe(fix);
  });

  it('reads the block stored on a workflow step', () => {
    expect(parsePayerBlock({ payerBlocked: 'limit', payerId: 'u1', payerProvider: 'codex', error: 'used up' })).toEqual({ reason: 'limit', fix: 'free_limit', payerId: 'u1', provider: 'codex' });
    expect(parsePayerBlock({ payerBlocked: 'no_account' })).toEqual({ reason: 'no_account', fix: 'connect_account', payerId: null, provider: null });
  });

  it('ignores a step that is not blocked on the payer', () => {
    for (const info of [null, undefined, {}, { payerBlocked: 'other' }, { runnerHold: { state: 'waiting' } }]) expect(parsePayerBlock(info)).toBeNull();
  });
});
