import { describe, expect, it } from 'vitest';
import { mergeCatalogDefinition, type CatalogDefinition } from './catalog-merge.ts';
import type { AutomationActionDef, AutomationDef } from './types.ts';

type RunAgent = Extract<AutomationActionDef, { kind: 'run_agent' }>;

const digest: RunAgent = { id: 'digest', kind: 'run_agent', agentId: '', agentSlug: 'team-digest', instruction: 'Sum up' };
const message: AutomationActionDef = { id: 'tell', kind: 'post_message', channelId: 'c1', body: 'Done' };
const base: CatalogDefinition = { name: 'Digest', description: 'Every day', projectId: null, trigger: { kind: 'schedule', cron: '0 9 * * *' }, actions: [digest] };
const next: CatalogDefinition = {
  name: 'Team digest',
  description: 'Each day',
  projectId: null,
  trigger: { kind: 'schedule', cron: '0 8 * * *' },
  actions: [{ ...digest, instruction: 'Sum up well' }],
};

const edited = (over: Partial<CatalogDefinition> = {}) => ({ id: 'a1', ...base, ...over }) as AutomationDef;
const chosen = (value: string) => (candidate: unknown) => candidate === value;

describe('a new catalog version and an edited automation (PLQ-958)', () => {
  it('takes the whole version when nobody edited anything', () => {
    expect(mergeCatalogDefinition(base, edited(), next)).toEqual(next);
  });

  it('keeps each edited field and takes the others', () => {
    const current = edited({ name: 'Morning', trigger: { kind: 'schedule', cron: '0 7 * * *' }, actions: [{ ...digest, postToChannelId: 'c1' }] });
    expect(mergeCatalogDefinition(base, current, next)).toEqual({
      ...next,
      name: 'Morning',
      trigger: { kind: 'schedule', cron: '0 7 * * *' },
      actions: [{ ...digest, instruction: 'Sum up well', postToChannelId: 'c1' }],
    });
  });

  it('keeps a chosen agent together: the slug of the version does not come back', () => {
    const { agentSlug: _slug, ...rest } = digest;
    const current = edited({ actions: [{ ...rest, agentId: 'mine' }] });
    const other = { ...next, actions: [{ ...digest, agentSlug: 'new-digest' }] };
    expect(mergeCatalogDefinition(base, current, other).actions).toEqual([{ ...rest, agentId: 'mine' }]);
  });

  it('does not count a different way to store the same as an edit', () => {
    const current = edited({ actions: [{ ...digest, instruction: 'Sum up ', replyToOwnerDm: false }] });
    expect(mergeCatalogDefinition(base, current, next).actions[0]).toMatchObject({ instruction: 'Sum up well' });
  });

  it('adds an action of the version, keeps an added one and does not bring back a removed one', () => {
    const two = { ...base, actions: [digest, message] };
    const mine: AutomationActionDef = { kind: 'post_message', channelId: 'c2', body: 'Mine' };
    const fresh: AutomationActionDef = { id: 'first', kind: 'post_message', channelId: 'c3', body: 'Start' };
    const result = mergeCatalogDefinition(two, edited({ actions: [digest, mine] }), { ...next, actions: [fresh, digest, message] });
    expect(result.actions).toEqual([fresh, digest, mine]);
  });

  it('drops an action the version dropped only when nobody edited it', () => {
    const two = { ...base, actions: [digest, message] };
    const mine = { ...digest, instruction: 'Mine' };
    expect(mergeCatalogDefinition(two, edited({ actions: [mine, message] }), { ...next, actions: [digest] }).actions).toEqual([mine]);
    const changed = { ...message, body: 'Edited' };
    expect(mergeCatalogDefinition(two, edited({ actions: [digest, changed] }), { ...next, actions: [digest] }).actions).toEqual([digest, changed]);
  });

  it('keeps the edited list when actions without ids cannot be matched', () => {
    const { id: _id, ...plain } = digest;
    const current = edited({ actions: [message, plain] });
    expect(mergeCatalogDefinition({ ...base, actions: [plain] }, current, { ...next, actions: [{ ...plain, instruction: 'New' }] }).actions).toEqual([message, plain]);
  });

  it('keeps everything when it is not known what the catalog gave before', () => {
    const current = edited({ name: 'Morning' });
    expect(mergeCatalogDefinition(null, current, next)).toEqual({ ...base, name: 'Morning' });
  });
});

describe('a setting chosen in the marketplace', () => {
  const withChannel = (postToChannelId: string): CatalogDefinition => ({ ...base, actions: [{ ...digest, postToChannelId }] });

  it('replaces the edited value of that field, but no edited text', () => {
    const current = edited({ actions: [{ ...digest, instruction: 'Mine', replyToOwnerDm: true }] });
    const after: CatalogDefinition = { ...base, actions: [{ ...digest, instruction: 'Sum up for c2', postToChannelId: 'c2' }] };
    expect(mergeCatalogDefinition(base, current, after, chosen('c2')).actions).toEqual([{ ...digest, instruction: 'Mine', postToChannelId: 'c2' }]);
  });

  it('leaves the edited value when that setting did not change', () => {
    const current = edited({ actions: [{ ...digest, postToChannelId: 'c9' }] });
    expect(mergeCatalogDefinition(withChannel('c1'), current, withChannel('c1'), chosen('c1')).actions).toEqual(current.actions);
  });
});
