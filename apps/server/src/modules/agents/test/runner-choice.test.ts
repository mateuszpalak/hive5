import { describe, expect, it } from 'vitest';
import { payerBlockReason, type AgentRunContext, type RunProvenance } from '@hive/contracts';
import { isUnattendedStart, markStartMode, runnerBlockedError, runnerChoice, runQueue } from '../runner-choice.ts';

/** PLQ-573 (D60): the agents module's inputs to `resolveRunRunner`. */

const own = new Set(['mine']);
const base = { option: null, context: null, agent: null, ownDeviceIds: own, serverMode: true, unattended: false };

describe('runnerChoice', () => {
  it('takes the caller option first; `server` means no choice once the server mode is off (attended)', () => {
    expect(runnerChoice({ ...base, option: 'device:x', agent: 'server' })).toBe('device:x');
    expect(runnerChoice({ ...base, option: 'server' })).toBe('server');
    expect(runnerChoice({ ...base, option: 'server', serverMode: false })).toBeNull();
    // unattended starts keep `server`: refused, never moved to a device without the b1 check
    expect(runnerChoice({ ...base, option: 'server', serverMode: false, unattended: true })).toBe('server');
    // ... and use only the device workflows / automations chose (PLQ-574), not stored settings
    expect(runnerChoice({ ...base, option: null, agent: 'device:mine', context: 'server', unattended: true })).toBeNull();
  });

  it('counts a carried or stored device only when it is the payer’s own (c1)', () => {
    expect(runnerChoice({ ...base, context: 'device:mine' })).toBe('device:mine');
    expect(runnerChoice({ ...base, context: 'device:theirs' })).toBeNull();
    expect(runnerChoice({ ...base, context: 'server', serverMode: false })).toBeNull();
    expect(runnerChoice({ ...base, agent: 'device:theirs' })).toBeNull();
    expect(runnerChoice({ ...base, agent: 'device:mine' })).toBe('device:mine');
  });

  it('uses the agent setting only while the server mode is on (an agent names no device, d1)', () => {
    expect(runnerChoice({ ...base, agent: 'server' })).toBe('server');
    expect(runnerChoice({ ...base, agent: 'my-device' })).toBeNull();
    expect(runnerChoice({ ...base, agent: 'server', serverMode: false })).toBeNull();
    expect(runnerChoice({ ...base, agent: 'device:mine', serverMode: false })).toBeNull();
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
      // a person's start carried over from another run (a handoff of someone else's agent) is attended
      [p('user'), false],
      [undefined, false],
    ] as const) {
      const c = ctx(given);
      markStartMode(c, { handedOff: false });
      expect(isUnattendedStart(c)).toBe(unattended);
    }
    // a handed-off run: the executor accepted it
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
    }
  });
});
