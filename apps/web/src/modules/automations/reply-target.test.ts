import { describe, expect, it } from 'vitest';
import { automationToCatalogFile, cleanAction, describeAction } from './logic';
import { OWNER_DM, withReplyTarget } from './reply-target';
import type { AutomationActionDef, AutomationDef } from './types';

const CHANNEL = '22222222-2222-4222-8222-222222222222';
const AGENT = '33333333-3333-4333-8333-333333333333';
const run: Extract<AutomationActionDef, { kind: 'run_agent' }> = { kind: 'run_agent', agentId: AGENT, instruction: 'Check', postToChannelId: CHANNEL };

describe('reply target of an agent action', () => {
  it('switches between a channel and the owner DM, keeping only one', () => {
    const dm = withReplyTarget(run, OWNER_DM);
    expect(dm).toEqual({ kind: 'run_agent', agentId: AGENT, instruction: 'Check', replyToOwnerDm: true });
    expect(withReplyTarget({ ...run, postToChannelId: '', replyToOwnerDm: true }, CHANNEL)).toEqual(run);
    expect(cleanAction({ ...run, replyToOwnerDm: true })).toEqual({ kind: 'run_agent', agentId: AGENT, instruction: 'Check', replyToOwnerDm: true });
  });

  it('describes it and publishes it to the catalog as replyTo dm owner', () => {
    expect(describeAction({ ...run, postToChannelId: '', replyToOwnerDm: true }, { agent: () => 'Guide' })).toBe('Agent Guide → mój DM z agentem');
    const a = {
      projectId: null,
      trigger: { kind: 'schedule', cron: '0 9 * * 1-5' },
      actions: [{ kind: 'run_agent', agentId: AGENT, instruction: 'Check', replyToOwnerDm: true }],
    } as unknown as AutomationDef;
    const file = automationToCatalogFile(a, { agents: [{ id: AGENT, name: 'Guide', slug: 'hive5-guide', avatar: null, role: '' }], workflows: [] });
    expect(file.settings).toEqual([]);
    expect(file.actions).toEqual([expect.objectContaining({ kind: 'run_agent', agentSlug: 'hive5-guide', replyTo: { dm: 'owner' } })]);
  });
});
