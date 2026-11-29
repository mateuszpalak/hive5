import { describe, expect, it } from 'vitest';
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk';
import type { ProviderSessionOptions, ProviderUserContext } from '@hive/plugin-sdk';
import { buildQueryOptions, exitPlanModeText, HIVE_PLAN_MODE_INSTRUCTIONS } from '../session.ts';

/** Claude provider 1.6.0: Hive5 „Najpierw plan” (PLQ-433) on top of Claude's plan mode. */

const log = { debug() {}, info() {}, warn() {}, error() {} };
const ctx: ProviderUserContext = { userId: 'u1', configDir: '/tmp/hive-none', log };
const ws = '/tmp/hive-plan-ws';

const base = (extra: Partial<ProviderSessionOptions>): ProviderSessionOptions => ({
  cwd: ws,
  systemPrompt: '',
  tools: [],
  toolContext: { orgId: 'o', actingUserId: 'u1' },
  permissionMode: 'full',
  sandbox: { allowedRoots: [ws], deniedPaths: [] },
  ...extra,
});

const build = (options: ProviderSessionOptions) => buildQueryOptions(ctx, options, { bin: '/bin/true' }, { abortController: new AbortController(), resume: null, toolContext: () => options.toolContext });
const ask = (canUseTool: CanUseTool | undefined, tool: string, input: Record<string, unknown>) => canUseTool!(tool, input, { signal: new AbortController().signal } as never);

describe('plan mode', () => {
  it('runs Claude in plan mode, read-only whatever mode the host passed', async () => {
    const submitted: string[] = [];
    const asked: string[] = [];
    const options = build(
      base({
        permissionMode: 'full',
        planMode: true,
        submitPlan: async (plan) => {
          submitted.push(plan);
          return 'Plan przekazany do akceptacji.';
        },
        requestApproval: async (r) => {
          asked.push(r.tool);
          return true;
        },
      }),
    );
    expect(options.permissionMode).toBe('plan');
    expect(options.planModeInstructions).toBe(HIVE_PLAN_MODE_INSTRUCTIONS);
    expect(options.disallowedTools).toEqual(expect.arrayContaining(['Write', 'Edit', 'Bash', 'AskUserQuestion', 'EnterPlanMode']));
    expect(options.disallowedTools).not.toContain('ExitPlanMode');

    expect(await ask(options.canUseTool, 'Read', { file_path: `${ws}/a.ts` })).toMatchObject({ behavior: 'allow' });
    for (const tool of ['Write', 'Edit', 'Bash', 'mcp__hive__post_message']) {
      const d = await ask(options.canUseTool, tool, { file_path: `${ws}/a.ts`, command: 'rm -rf .' });
      expect(d).toMatchObject({ behavior: 'deny' });
      expect((d as { message: string }).message).toContain('Najpierw plan');
    }
    // nothing asked the person: before the plan is approved there is nothing to approve
    expect(asked).toEqual([]);

    // ExitPlanMode hands the plan to Hive5 and tells the agent to stop
    const exit = await ask(options.canUseTool, 'ExitPlanMode', { plan: '# Plan\n1. Napraw' });
    expect(exit).toEqual({ behavior: 'deny', message: 'Plan przekazany do akceptacji.' });
    expect(submitted).toEqual(['# Plan\n1. Napraw']);
    expect(await ask(options.canUseTool, 'ExitPlanMode', {})).toMatchObject({ behavior: 'deny', message: expect.stringContaining('argumencie `plan`') });
    expect(submitted).toHaveLength(1);
  });

  it('is off without planMode (or without a submitPlan callback): the host mode applies', async () => {
    const full = build(base({ permissionMode: 'full' }));
    expect(full.permissionMode).toBe('default');
    expect(full.planModeInstructions).toBeUndefined();
    expect(full.disallowedTools).toContain('ExitPlanMode');
    expect(await ask(full.canUseTool, 'Write', { file_path: `${ws}/a.ts` })).toMatchObject({ behavior: 'allow' });
    expect(await ask(full.canUseTool, 'ExitPlanMode', { plan: 'x' })).toMatchObject({ behavior: 'deny' });

    const noCallback = build(base({ permissionMode: 'full', planMode: true }));
    expect(noCallback.permissionMode).toBe('default');
  });

  it('reads the plan text of an ExitPlanMode call', () => {
    expect(exitPlanModeText({ plan: ' Plan ' })).toBe(' Plan ');
    expect(exitPlanModeText({ plan: '  ' })).toBeNull();
    expect(exitPlanModeText({ planFilePath: '/x' })).toBeNull();
    expect(exitPlanModeText(null)).toBeNull();
  });
});
