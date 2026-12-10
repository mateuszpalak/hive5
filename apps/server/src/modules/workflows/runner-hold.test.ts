import type { RunnerHold } from '@hive/contracts';
import { describe, expect, it } from 'vitest';
import { decodeRunnerHold, encodeRunnerHold, EXECUTORS, runnerHoldJson, stepRunnerHold } from './executors.ts';

const waiting: RunnerHold = { state: 'waiting', deviceId: 'd1', anyDevice: false, deadline: '2026-12-04T10:00:00.000Z', coalesced: 2 };
const blocked: RunnerHold = { state: 'blocked', reason: 'no_device', deviceId: null };

describe('runnerHold codec', () => {
  it('encodes a hold as JSON and decodes it back', () => {
    for (const hold of [waiting, blocked]) {
      const json = encodeRunnerHold(hold);
      expect(JSON.parse(JSON.stringify(json))).toEqual(hold);
      expect(decodeRunnerHold(json)).toEqual(hold);
      expect(runnerHoldJson.decode(json)).toEqual(hold);
    }
  });

  it('decodes only a valid hold', () => {
    expect(decodeRunnerHold(null)).toBeNull();
    expect(decodeRunnerHold('blocked')).toBeNull();
    expect(decodeRunnerHold({ state: 'blocked', reason: 'nope' })).toBeNull();
    expect(decodeRunnerHold({ state: 'waiting', deviceId: 'd1' })).toBeNull();
    expect(runnerHoldJson.safeDecode({ state: 'other' }).success).toBe(false);
  });

  it('keeps an out-of-schema hold as it is when encoding', () => {
    const odd = { state: 'waiting', deviceId: 'x'.repeat(100), anyDevice: true, deadline: 'later' } as const;
    expect(encodeRunnerHold(odd)).toEqual(odd);
  });

  it('reads the hold from a step meta', () => {
    expect(stepRunnerHold({ meta: { runnerHold: encodeRunnerHold(waiting) } })).toEqual(waiting);
    expect(stepRunnerHold({ meta: {} })).toBeNull();
  });
});

describe('EXECUTORS', () => {
  it('has one executor per node kind', () => {
    expect(Object.keys(EXECUTORS).sort()).toEqual(['action', 'agent', 'approval', 'condition', 'decision', 'end', 'human_task', 'start']);
  });
});
