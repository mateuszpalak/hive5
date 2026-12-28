import { describe, expect, it } from 'vitest';
import { payerBlockFix, payerBlockReason, type AgentRunContext, type RunProvenance } from '@hive/contracts';
import { isUnattendedStart, markStartMode, runnerBlockedError, runnerChoice, runQueue } from '../runner-choice.ts';

const own = new Set(['mine']);
const base = { option: null, context: null, ownDeviceIds: own, unattended: false };

describe('runnerChoice', () => {
  it('takes the caller option first; `server` stays an explicit choice, so the run is blocked and never moved (D146)', () => {
    expect(runnerChoice({ ...base, option: 'device:x', context: 'device:mine' })).toBe('device:x');
    expect(runnerChoice({ ...base, option: 'server' })).toBe('server');
    expect(runnerChoice({ ...base, option: 'server', unattended: true })).toBe('server');
    expect(runnerChoice({ ...base, context: 'server' })).toBe('server');
    expect(runnerChoice({ ...base, context: 'server', unattended: true })).toBeNull();
    expect(runnerChoice(base)).toBeNull();
  });

  it('counts a carried device only when it is the payer’s own (c1)', () => {
    expect(runnerChoice({ ...base, context: 'device:mine' })).toBe('device:mine');
    expect(runnerChoice({ ...base, context: 'device:theirs' })).toBeNull();
    expect(runnerChoice({ ...base, context: 'my-device' })).toBeNull();
  });
});

describe('start mode, queue and blocked text', () => {
  const p = (kind: RunProvenance['kind'], onBehalfOfOwner = false): RunProvenance => ({ kind, onBehalfOfOwner });

  it('marks a start unattended from the provenance the caller gave (b1), never from the run’s own', () => {
    const ctx = (provenance?: RunProvenance): AgentRunContext => ({ ...(provenance ? { provenance } : {}), runnerStart: 'forged' });
    for (const [given, unattended] of [
      [p('webhook'), true],
      [p('schedule', true), true],
      [p('workflow'), true],
      [p('workflow', true), false],
      [p('user', true), false],
      [p('user'), false],
      [undefined, false],
    ] as const) {
      const c = ctx(given);
      markStartMode(c, { handedOff: false });
      expect(isUnattendedStart(c)).toBe(unattended);
    }
    const handed = ctx(p('webhook'));
    markStartMode(handed, { handedOff: true });
    expect(isUnattendedStart(handed)).toBe(false);
  });

  it('waits 24 h for workflows and automations, 30 min otherwise', () => {
    expect(runQueue({ workflowRunId: 'w' })).toBe('workflow');
    expect(runQueue({ automationId: 'a' })).toBe('workflow');
    expect(runQueue({})).toBe('chat');
    expect(runnerBlockedError('wait_expired', 'workflow')).toMatch(/within 24 hours/);
  });

  it('says why and offers "Hand off…" in a text the payer-block check recognises', () => {
    for (const reason of ['no_device', 'wait_expired', 'needs_sandbox', 'needs_network_restriction', 'server_disabled', 'device_unavailable', 'invalid_choice'] as const) {
      const text = runnerBlockedError(reason);
      expect(text).toContain('Hand off');
      expect(text).not.toContain(String.fromCharCode(0x2014));
      expect(payerBlockReason(text)).toBe('no_runner');
      expect(payerBlockFix('no_runner', text)).toBe(reason === 'no_device' ? 'add_device' : 'check_devices');
    }
  });
});
