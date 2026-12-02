import { describe, expect, it } from 'vitest';
import { createOrcaHandoffBodySchema, linearIssueOfTask, orcaHandoffPrompt, taskKeyPrefix, untrustedCommentMetadata } from './orca-handoff.ts';

/** PLQ-546 (D54): the pure parts of "Open in Orca". */
describe('orca handoff', () => {
  it('finds the Linear issue of a synced task or of a Linear link, never anything else', () => {
    const base = { source: { kind: 'hive' as const }, context: {}, links: [] };
    expect(linearIssueOfTask(base)).toBeNull();
    expect(linearIssueOfTask({ ...base, source: { kind: 'linear', externalId: 'x', url: 'https://linear.app/plq/issue/PLQ-546/orca' }, context: { linear: { identifier: 'PLQ-546' } } })).toBe(
      'PLQ-546',
    );
    expect(linearIssueOfTask({ ...base, source: { kind: 'linear', externalId: 'x', url: 'https://linear.app/plq/issue/PLQ-7' } })).toBe('PLQ-7');
    expect(linearIssueOfTask({ ...base, links: [{ kind: 'url', url: 'https://linear.app/plq/issue/ENG-12/title' }] })).toBe('ENG-12');
    expect(linearIssueOfTask({ ...base, links: [{ kind: 'url', url: 'https://evil.example/linear.app/x/issue/ENG-12' }] })).toBeNull();
    expect(linearIssueOfTask({ ...base, source: { kind: 'linear' }, context: { linear: { identifier: '--json' } } })).toBeNull();
  });

  it('builds the prompt and the task key prefix', () => {
    expect(orcaHandoffPrompt({ title: 'Fix the login', description: '  Error 500 \n' }, 'WEB-1')).toBe('WEB-1: Fix the login\n\nError 500');
    expect(orcaHandoffPrompt({ title: 'X', description: '' }, 'WEB-2')).toBe('WEB-2: X');
    expect(taskKeyPrefix('web-app')).toBe('WEBA');
    expect(taskKeyPrefix('--')).toBe('TASK');
  });

  it('requires the outside-billing confirmation and checks ids', () => {
    const body = { taskId: '00000000-0000-4000-8000-000000000001', deviceId: '00000000-0000-4000-8000-000000000002', repoId: 'r1', agent: 'claude', prompt: 'p' };
    expect(createOrcaHandoffBodySchema.safeParse(body).success).toBe(false);
    expect(createOrcaHandoffBodySchema.parse({ ...body, outsideBilling: true })).toMatchObject({ linkLinear: true, repoName: '' });
    expect(createOrcaHandoffBodySchema.safeParse({ ...body, repoId: 'path:/etc', outsideBilling: true }).success).toBe(false);
    expect(createOrcaHandoffBodySchema.safeParse({ ...body, agent: '-x', outsideBilling: true }).success).toBe(false);
  });

  it('reads untrusted comment metadata defensively', () => {
    expect(untrustedCommentMetadata({ source: 'linear', author: 'Ala' })).toBeNull();
    expect(untrustedCommentMetadata({ untrusted: true, author: 'Orca', transcript: [{ role: 'assistant', text: 'ok' }, { role: 'x', text: 'no' }, 'bad'] })).toEqual({
      untrusted: true,
      author: 'Orca',
      source: '',
      transcript: [{ role: 'assistant', text: 'ok' }],
    });
  });
});
