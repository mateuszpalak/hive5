import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentDetails, AuthTokenResponse, Id } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { openPauseOf } from '../limit-pause.ts';
import { recoverRestartedRuns } from '../repo.ts';

/** PLQ-436: runs a server restart interrupted wait for „Kontynuuj” instead of failing or resuming by themselves. */

let t: TestApp;
let ala: AuthTokenResponse;
let agent: AgentDetails;

beforeAll(async () => {
  t = await createTestApp({ modules: ['agents'] });
  ala = await t.login('ala-restart@example.com', 'Ala');
  const res = await t.app.inject({ method: 'POST', url: '/api/agents', headers: t.bearer(ala.token), payload: { name: 'Po restarcie' } });
  agent = (res.json() as { agent: AgentDetails }).agent;
});

afterAll(async () => {
  await t?.close();
});

async function run(status: string, context: Record<string, unknown>): Promise<Id> {
  const [row] = await t.db<{ id: Id }[]>`
    INSERT INTO agent_runs (agent_id, org_id, acting_user_id, status, prompt, context, provider)
    VALUES (${agent.id}, ${agent.orgId}, ${ala.user.id}, ${status}, 'Popraw README', ${t.db.json(context as never)}, 'claude') RETURNING id`;
  return row!.id;
}

const statusOf = async (id: Id) => (await t.db<{ status: string; error: string | null }[]>`SELECT status, error FROM agent_runs WHERE id = ${id}`)[0]!;

describe('restart pauses', () => {
  it('parks working runs with a restart pause; queued runs, workflow steps and kept runs are handled as before', async () => {
    const chat = await run('running', { channelId: crypto.randomUUID(), runTitle: 'Wzmianka: popraw README' });
    const blocked = await run('blocked', {});
    const queued = await run('queued', {});
    const step = await run('running', { workflowRunId: crypto.randomUUID() });
    const kept = await run('running', {});
    await t.db`
      INSERT INTO agent_approvals (run_id, agent_id, org_id, acting_user_id, kind, title, status)
      VALUES (${blocked}, ${agent.id}, ${agent.orgId}, ${ala.user.id}, 'request', 'Czy mogę?', 'pending')`;

    const out = await recoverRestartedRuns(t.db, [kept]);
    expect(out.pauseIds).toHaveLength(2);
    expect(out.failed).toBe(2);
    for (const id of [chat, blocked]) {
      expect((await statusOf(id)).status).toBe('blocked');
      expect(await openPauseOf(t.db, id)).toMatchObject({ reason: 'restart', status: 'pending', windowId: 'restart', payerId: ala.user.id, actingUserId: ala.user.id });
    }
    expect((await openPauseOf(t.db, chat))?.title).toBe('Wzmianka: popraw README');
    expect(await statusOf(queued)).toEqual({ status: 'failed', error: 'Przebieg przerwany przez restart serwera' });
    expect((await statusOf(step)).status).toBe('failed');
    expect((await statusOf(kept)).status).toBe('running');
    // the approval died with the process (it is asked again after „Kontynuuj”)
    expect((await t.db<{ status: string }[]>`SELECT status FROM agent_approvals WHERE run_id = ${blocked}`)[0]!.status).toBe('cancelled');

    // a second boot keeps the waiting runs as they are
    const again = await recoverRestartedRuns(t.db, [kept, chat, blocked]);
    expect(again).toEqual({ failed: 0, pauseIds: [] });
  });
});
