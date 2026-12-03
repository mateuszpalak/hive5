import { describe, expect, it } from 'vitest';
import { payerBlockReason, type RunProvenance } from '@hive/contracts';
import { isUnattended, runnerBlockedError, runnerChoice, runQueue, runStartMode } from '../runner-choice.ts';

/** PLQ-573 (D60): the agents module's inputs to `resolveRunRunner`. */

const own = new Set(['mine']);
const base = { option: null, context: null, agent: null, ownDeviceIds: own, serverMode: true, unattended: false };

describe('runnerChoice', () => {
  it('takes the caller option first; `server` means no choice once the server mode is off (attended)', () => {
    expect(runnerChoice({ ...base, option: 'device:x', agent: 'server' })).toBe('device:x');
    expect(runnerChoice({ ...base, option: 'server' })).toBe('server');
    expect(runnerChoice({ ...base, option: 'server', serverMode: false })).toBeNull();
    // unattended starts keep `server` (forced by workflows / automations until PLQ-574): blocked, never moved
    expect(runnerChoice({ ...base, option: 'server', serverMode: false, unattended: true })).toBe('server');
    // ... and run on the server as before D60 while the server mode is on, whatever else is set
    expect(runnerChoice({ ...base, option: null, agent: 'device:mine', unattended: true })).toBe('server');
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

  it('treats schedule / webhook / event / workflow starts without owner authority as unattended', () => {
    expect(isUnattended(p('webhook'))).toBe(true);
    expect(isUnattended(p('schedule'))).toBe(true);
    expect(isUnattended(p('workflow'))).toBe(true);
    expect(isUnattended(p('workflow', true))).toBe(false);
    expect(isUnattended(p('user'))).toBe(false);
    expect(isUnattended(null)).toBe(false);
  });

  it('keeps a forced `server` of an unattended start on the server while the mode is on (h2)', () => {
    expect(runStartMode(true, 'server', true)).toBe('attended');
    expect(runStartMode(true, 'server', false)).toBe('unattended');
    expect(runStartMode(true, null, true)).toBe('unattended');
    expect(runStartMode(false, null, false)).toBe('attended');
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
