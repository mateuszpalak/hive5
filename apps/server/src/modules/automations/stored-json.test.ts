import { describe, expect, it } from 'vitest';
import { toAutomation } from './repo.ts';
import { STORED_DEFINITION_INVALID, storedSteps } from './stored-json.ts';

function capture() {
  const calls: { obj: object; msg: string }[] = [];
  return { calls, log: { warn: (obj: object, msg: string) => void calls.push({ obj, msg }) } };
}

const row = {
  id: 'a1',
  orgId: 'o1',
  projectId: null,
  name: 'Nightly',
  description: '',
  enabled: true,
  trigger: { kind: 'schedule', cron: '0 3 * * *' },
  actions: [{ kind: 'post_message', channelId: 'c1', body: 'hi' }],
  dedupeKey: 'k',
  ownerId: 'u1',
  createdBy: null,
  catalogSlug: null,
  lastRunAt: null,
  lastStatus: null,
  configMissing: null,
  runWhere: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

describe('stored automation definitions', () => {
  it('reads a valid definition as it is', () => {
    const { calls, log } = capture();
    const automation = toAutomation(row, log);
    expect(automation).toMatchObject({ enabled: true, trigger: row.trigger, actions: row.actions, configMissing: [] });
    expect(calls).toEqual([]);
  });

  it('disables an automation whose stored actions are invalid instead of running them', () => {
    const { calls, log } = capture();
    const automation = toAutomation({ ...row, actions: [{ kind: 'drop_database' }] }, log);
    expect(automation).toMatchObject({ enabled: false, actions: [], configMissing: [STORED_DEFINITION_INVALID] });
    expect(calls).toHaveLength(1);
  });

  it('drops malformed run steps', () => {
    const { log } = capture();
    const step = { index: 0, kind: 'post_message', status: 'succeeded', output: null, error: null, startedAt: 'a', finishedAt: 'b' };
    expect(storedSteps([step, { index: 'x' }], log, 'r1')).toEqual([step]);
  });
});
