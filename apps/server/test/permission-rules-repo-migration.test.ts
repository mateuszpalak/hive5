import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVER_SRC } from '../src/core/config.ts';
import { createDb, type Db } from '../src/core/db.ts';
import { collectMigrations, runMigrations } from '../src/core/migrate.ts';
import { createTestDatabase, dropDatabase } from './test-db.ts';

/** PLQ-458 (D36): migration 237 binds existing file permission rules to a repository. */

describe('file permission rules per repository migration (237 agents)', () => {
  let url: string;
  let db: Db;
  beforeAll(async () => {
    url = await createTestDatabase(null, { empty: true });
    db = createDb(url, { max: 2 });
  });
  afterAll(async () => {
    await db.end();
    await dropDatabase(url);
  });

  it('assigns file rules to the repository they were made in, leaves other rules alone, idempotently', async () => {
    const all = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: join(SERVER_SRC, 'modules') });
    const target = all.find((m) => m.id === '237_agents_permission_rules_repo');
    expect(target).toBeDefined();
    await runMigrations(
      db,
      all.filter((m) => m.id !== target!.id),
    );
    const [org] = await db<{ id: string }[]>`INSERT INTO orgs (name, slug) VALUES ('Acme', 'acme') RETURNING id`;
    const orgId = org!.id;
    const [user] = await db<{ id: string }[]>`INSERT INTO users (email, name) VALUES ('ala@example.com', 'Ala') RETURNING id`;
    const userId = user!.id;
    const [ag] = await db<{ id: string }[]>`INSERT INTO agents (org_id, slug, name) VALUES (${orgId}, 'dev', 'Dev') RETURNING id`;
    const agentId = ag!.id;
    const project = async (slug: string) => (await db<{ id: string }[]>`INSERT INTO projects (org_id, name, slug) VALUES (${orgId}, ${slug}, ${slug}) RETURNING id`)[0]!.id;
    const repo = async (projectId: string, slug: string, primary: boolean) =>
      (
        await db<{ id: string }[]>`INSERT INTO project_repos (org_id, project_id, slug, name, source_kind, source, is_primary, position)
           VALUES (${orgId}, ${projectId}, ${slug}, ${slug}, 'url', ${`file:///srv/${slug}`}, ${primary}, ${primary ? 0 : 1}) RETURNING id`
      )[0]!.id;
    const shop = await project('sklep');
    const web = await repo(shop, 'web', true);
    const payments = await repo(shop, 'payments', false);
    const bare = await project('bez-repo');
    const [board] = await db<{ id: string }[]>`INSERT INTO task_boards (org_id, project_id, name, slug, is_default) VALUES (${orgId}, ${shop}, 'Główna', 'glowna', true) RETURNING id`;
    const [task] = await db<{ id: string }[]>`
      INSERT INTO tasks (org_id, project_id, board_id, repo_id, number, title, status, created_by_kind)
      VALUES (${orgId}, ${shop}, ${board!.id}, ${payments}, 1, 'Płatności', 'todo', 'user') RETURNING id`;

    /** a rule with the run and approval it came from */
    const rule = async (kind: string, pattern: string, projectId: string | null, run: { context: Record<string, unknown>; cwd: string | null; status?: string } | null) => {
      let approvalId: string | null = null;
      if (run) {
        const [r] = await db<{ id: string }[]>`
          INSERT INTO agent_runs (agent_id, org_id, acting_user_id, status, prompt, context, provider, cwd)
          VALUES (${agentId}, ${orgId}, ${userId}, ${run.status ?? 'succeeded'}, 'x', ${db.json(run.context as never)}, 'claude', ${run.cwd}) RETURNING id`;
        const [a] = await db<{ id: string }[]>`
          INSERT INTO agent_approvals (run_id, agent_id, org_id, acting_user_id, kind, title, status)
          VALUES (${r!.id}, ${agentId}, ${orgId}, ${userId}, 'tool', 'Edycja', 'approved') RETURNING id`;
        approvalId = a!.id;
      }
      const [row] = await db<{ id: string }[]>`
        INSERT INTO agent_permission_rules (org_id, project_id, agent_id, applies_to_user_id, kind, pattern, created_by, source_approval_id)
        VALUES (${orgId}, ${projectId}, ${agentId}, ${userId}, ${kind}, ${pattern}, ${userId}, ${approvalId}) RETURNING id`;
      return row!.id;
    };
    const viaRunRepo = await rule('edit_path', 'a/**', shop, { context: { projectId: shop, repoId: payments }, cwd: '/data/workspaces/runs/r1' });
    const viaTask = await rule('write_path', 'b/**', shop, { context: { projectId: shop, taskId: task!.id }, cwd: `/data/workspaces/${task!.id}` });
    const viaPrimary = await rule('edit_path', 'c/**', shop, { context: { projectId: shop }, cwd: '/data/workspaces/t9' });
    const noSource = await rule('edit_path', 'd/**', shop, null);
    const scratch = await rule('edit_path', 'e/**', shop, { context: { projectId: shop }, cwd: '/data/workspaces/agents/a1' });
    const command = await rule('bash_prefix', 'npm test', shop, { context: { projectId: shop, repoId: payments }, cwd: '/data/workspaces/runs/r2' });
    const noRepos = await rule('edit_path', 'f/**', bare, { context: { projectId: bare }, cwd: '/data/workspaces/t8' });
    const noProject = await rule('edit_path', 'g/**', null, { context: {}, cwd: '/data/workspaces/agents/a1' });
    // a run that is still going gets its repository too
    const [live] = await db<{ id: string }[]>`
      INSERT INTO agent_runs (agent_id, org_id, acting_user_id, status, prompt, context, provider, cwd)
      VALUES (${agentId}, ${orgId}, ${userId}, 'running', 'x', ${db.json({ projectId: shop, taskId: task!.id } as never)}, 'claude', ${`/data/workspaces/${task!.id}`}) RETURNING id`;

    expect((await runMigrations(db, all)).applied).toEqual(['237_agents_permission_rules_repo']);
    const repoOf = async (id: string) => (await db<{ repoId: string | null }[]>`SELECT repo_id FROM agent_permission_rules WHERE id = ${id}`)[0]!.repoId;
    expect(await repoOf(viaRunRepo)).toBe(payments);
    expect(await repoOf(viaTask)).toBe(payments);
    expect(await repoOf(viaPrimary)).toBe(web);
    expect(await repoOf(noSource)).toBe(web);
    expect(await repoOf(scratch)).toBeNull();
    expect(await repoOf(command)).toBeNull();
    expect(await repoOf(noRepos)).toBeNull();
    expect(await repoOf(noProject)).toBeNull();
    const [liveRow] = await db<{ repoId: string | null }[]>`SELECT repo_id FROM agent_runs WHERE id = ${live!.id}`;
    expect(liveRow!.repoId).toBe(payments);
    // finished runs are not touched
    expect(await db`SELECT 1 FROM agent_runs WHERE status = 'succeeded' AND repo_id IS NOT NULL`).toHaveLength(0);

    // the same pattern may now exist once per repository
    await db`INSERT INTO agent_permission_rules (org_id, project_id, repo_id, agent_id, applies_to_user_id, kind, pattern) VALUES (${orgId}, ${shop}, ${web}, ${agentId}, ${userId}, 'edit_path', 'a/**')`;
    await expect(
      db`INSERT INTO agent_permission_rules (org_id, project_id, repo_id, agent_id, applies_to_user_id, kind, pattern) VALUES (${orgId}, ${shop}, ${web}, ${agentId}, ${userId}, 'edit_path', 'a/**')`,
    ).rejects.toThrow(/agent_permission_rules_unique_idx/);

    // idempotent: a second run changes nothing (the scratch rule stays without a repository)
    const snapshot = await db`SELECT id, repo_id FROM agent_permission_rules ORDER BY id`;
    await db.unsafe(target!.sql);
    expect(await db`SELECT id, repo_id FROM agent_permission_rules ORDER BY id`).toEqual(snapshot);

    // deleting a repository deletes its file rules (never widened to "no repository")
    await db`DELETE FROM project_repos WHERE id = ${payments}`;
    expect(await db`SELECT 1 FROM agent_permission_rules WHERE id IN (${viaRunRepo}, ${viaTask})`).toHaveLength(0);
    expect(await repoOf(command)).toBeNull();
  });
});
