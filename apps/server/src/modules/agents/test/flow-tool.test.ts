import { describe, expect, it } from 'vitest';
import type { DescribedFlow } from '@hive/contracts';
import type { ToolCallContext } from '@hive/plugin-sdk';
import { createLogger } from '../../../core/logger.ts';
import type { ServiceRegistry } from '../../../sdk.ts';
import { refuseWritesWhenReadOnly } from '../plan-tools.ts';
import { buildHiveTools } from '../tools.ts';

function setup(projectId: string | null = 'p1') {
  const recorded: DescribedFlow[][] = [];
  const tools = buildHiveTools({
    services: { optional: () => undefined } as unknown as ServiceRegistry,
    log: createLogger({ level: 'silent' }),
    agent: { id: 'agent1', name: 'Dev', orgId: 'org', ownerId: null, authorId: null, knowledgeScope: { kind: 'org' } },
    orgId: 'org',
    actingUserId: 'u1',
    runId: 'r1',
    context: projectId ? { projectId } : {},
    requestApproval: async () => ({ approved: false, status: 'rejected', comment: null, decidedBy: null }),
    recordFlow: async (flows) => void recorded.push(flows),
  });
  const tool = refuseWritesWhenReadOnly(tools).find((t) => t.name === 'describe_flow');
  const call = async (stages: unknown) => tool!.handler(tool!.inputSchema.parse({ flows: [{ title: 'Refund', stages }] }), {} as ToolCallContext);
  return { tool, call, recorded };
}

describe('the describe_flow tool (PLQ-979, D230)', () => {
  it('is there only for a run in a project, also when the run is read-only', () => {
    expect(setup(null).tool).toBeUndefined();
    expect(setup().tool!.readOnly).toBe(true);
  });

  it('records the steps, and asks for the code behind every step that is not the same', async () => {
    const { call, recorded } = setup();
    const page = { title: 'Order page', state: 'same' };
    const button = { title: 'Refund button', state: 'new' };
    expect(await call([[page]])).toMatchObject({ isError: true });
    expect(await call([[page], [button]])).toMatchObject({ isError: true, content: expect.stringContaining('"Refund button"') });
    expect(recorded).toEqual([]);
    const answer = await call([[page], [{ ...button, links: [{ path: 'src/refund.ts', line: 3 }] }]]);
    expect(answer.isError).toBeFalsy();
    expect(recorded[0]![0]!.stages[1]).toEqual([{ ...button, links: [{ path: 'src/refund.ts', line: 3 }] }]);
  });
});
