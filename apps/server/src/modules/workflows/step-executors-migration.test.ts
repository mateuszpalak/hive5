import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows'] });
});

afterAll(() => t.close());

it('migration 520 keeps only the step executors with an accepted handoff in the audit log', async () => {
  const { user } = await t.login('ala@example.com', 'Ala');
  const db = t.db;
  const [org] = await db<{ id: string }[]>`SELECT id FROM orgs LIMIT 1`;
  const [wf] = await db<{ id: string }[]>`INSERT INTO workflows (org_id, slug, name, graph) VALUES (${org!.id}, 'w', 'W', '{}'::jsonb) RETURNING id`;
  const context = { lane: 'a', stepExecutors: { accepted: { executorUserId: user.id, maxTurns: 4 }, injected: { executorUserId: user.id } } };
  const [run] = await db<{ id: string }[]>`
    INSERT INTO workflow_runs (workflow_id, workflow_version, org_id, status, context, started_by_kind)
    VALUES (${wf!.id}, 1, ${org!.id}, 'blocked', ${db.json(context)}, 'system') RETURNING id`;
  await db`
    INSERT INTO audit_log (org_id, actor_kind, action, target, data)
    VALUES (${org!.id}, 'system', 'workflow.step.handed_off', ${run!.id}, ${db.json({ nodeId: 'accepted', executorUserId: user.id })})`;
  const sql = await readFile(new URL('./migrations/520_workflows_step_executors.sql', import.meta.url), 'utf8');
  for (let i = 0; i < 2; i++) {
    await db.unsafe(sql);
    const [row] = await db`SELECT context, step_executors FROM workflow_runs WHERE id = ${run!.id}`;
    expect(row).toEqual({ context: { lane: 'a' }, stepExecutors: { accepted: { executorUserId: user.id, maxTurns: 4 } } });
  }
});
