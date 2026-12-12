import { describe, expect, it } from 'vitest';
import { automationToCatalogFile } from './logic';
import type { AutomationDef } from './types';

const P = '11111111-1111-4111-8111-111111111111';
const C = '22222222-2222-4222-8222-222222222222';
const A = '33333333-3333-4333-8333-333333333333';
const W = '44444444-4444-4444-8444-444444444444';

describe('automationToCatalogFile', () => {
  it('turns org ids into settings and references agents / workflows by slug', () => {
    const a = {
      projectId: P,
      trigger: { kind: 'webhook', source: 'sentry', event: 'issue.created' },
      actions: [
        { kind: 'create_task', projectId: '', title: 'Błąd: {{issue.title}}' },
        { kind: 'run_agent', agentId: A, instruction: 'Zbadaj', postToChannelId: C },
        { kind: 'run_workflow', workflowId: W },
        { kind: 'post_message', channelId: C, body: 'Hej' },
      ],
    } as unknown as AutomationDef;
    const file = automationToCatalogFile(a, {
      agents: [{ id: A, name: 'Triager', slug: 'bug-triager', avatar: null, role: '' }],
      workflows: [{ id: W, name: 'Bugfix', slug: 'bugfix-sentry', projectId: null, needsTask: false }],
    });
    expect(file.settings).toEqual([
      { key: 'projectId', label: 'Projekt', type: 'project', required: true },
      { key: 'channelId', label: 'Kanał', type: 'channel', required: true },
    ]);
    expect(file.actions).toEqual([
      expect.objectContaining({ kind: 'create_task', projectId: '{{settings.projectId}}' }),
      expect.objectContaining({ kind: 'run_agent', agentSlug: 'bug-triager', replyTo: { channelId: '{{settings.channelId}}' } }),
      expect.objectContaining({ kind: 'run_workflow', workflowSlug: 'bugfix-sentry' }),
      expect.objectContaining({ kind: 'post_message', channelId: '{{settings.channelId}}' }),
    ]);
    expect(JSON.stringify(file)).not.toContain(P);
  });

  it('refuses agents without a slug', () => {
    const a = { projectId: null, trigger: { kind: 'event', event: 'task.created' }, actions: [{ kind: 'run_agent', agentId: A, instruction: 'x' }] } as unknown as AutomationDef;
    expect(() => automationToCatalogFile(a, { agents: [], workflows: [] })).toThrow(/slugu/);
  });
});
