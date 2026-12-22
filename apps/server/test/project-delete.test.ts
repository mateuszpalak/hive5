import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACTIVE_RUN_STATUSES, type Project, type ProjectRepo, type Task } from '@hive/contracts';
import { createTestApp, type TestApp } from './helpers.ts';

describe('archive and delete a project', () => {
  let t: TestApp;
  let owner: { token: string; id: string };
  let member: { token: string; id: string };
  let orgId: string;

  beforeAll(async () => {
    t = await createTestApp({ modules: ['tasks', 'knowledge', 'agents', 'chat', 'workflows', 'apps', 'automations'] });
    const a = await t.login('ola@example.com', 'Ola');
    const b = await t.login('marek@example.com', 'Marek');
    owner = { token: a.token, id: a.user.id };
    member = { token: b.token, id: b.user.id };
    orgId = (await t.app.inject({ url: '/api/me', headers: t.bearer(owner.token) })).json<{ orgs: { id: string }[] }>().orgs[0]!.id;
  });
  afterAll(() => t?.close());

  const inject = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, token: string, payload?: object) =>
    t.app.inject({ method, url, headers: t.bearer(token), ...(payload ? { payload } : {}) });

  async function newProject(name: string): Promise<Project> {
    const res = await inject('POST', '/api/projects', owner.token, { name });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<{ project: Project }>().project;
  }
  const archive = (p: Project, archived = true) => inject('PATCH', `/api/projects/${p.id}`, owner.token, { archived });
  const count = async (sql: string, ...params: unknown[]) => (await t.db.unsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${sql}`, params as never[]))[0]!.n;

  it('refuses writes to an archived project with 409 project_archived and still serves reads', async () => {
    const project = await newProject('Read only');
    const task = (await inject('POST', '/api/tasks', owner.token, { projectId: project.id, title: 'Before archiving' })).json<{ task: Task }>().task;
    expect((await archive(project)).statusCode).toBe(200);

    const refused = [
      await inject('POST', '/api/tasks', owner.token, { projectId: project.id, title: 'New' }),
      await inject('PATCH', `/api/tasks/${task.id}`, owner.token, { title: 'Changed' }),
      await inject('POST', `/api/tasks/${task.id}/comments`, owner.token, { body: 'A comment' }),
      await inject('DELETE', `/api/tasks/${task.id}`, owner.token),
      await inject('POST', `/api/tasks/projects/${project.id}/boards`, owner.token, { name: 'Another board' }),
      await inject('POST', `/api/projects/${project.id}/repos`, owner.token, { name: 'web', source: 'acme/web' }),
      await inject('PUT', `/api/workflows/gate-rules/projects/${project.id}`, owner.token, { rules: {} }),
      await inject('POST', '/api/knowledge/docs', owner.token, { scope: { kind: 'project', projectId: project.id }, type: 'note', title: 'Note', body: 'x' }),
      await inject('POST', '/api/chat/channels', owner.token, { name: 'archived-room', kind: 'public', projectId: project.id }),
    ];
    for (const res of refused) {
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json<{ error: { code: string; key?: string } }>().error).toMatchObject({ code: 'project_archived', key: 'projectArchived' });
    }

    expect((await inject('GET', `/api/tasks/${task.id}`, owner.token)).statusCode).toBe(200);
    expect((await inject('GET', `/api/projects/${project.id}`, owner.token)).statusCode).toBe(200);
    expect((await inject('GET', `/api/projects/${project.id}/repos`, owner.token)).statusCode).toBe(200);
    expect((await inject('GET', '/api/projects', owner.token)).json<{ projects: Project[] }>().projects.map((p) => p.id)).not.toContain(project.id);
    expect((await inject('GET', '/api/projects?archived=1', owner.token)).json<{ projects: Project[] }>().projects.map((p) => p.id)).toContain(project.id);

    expect((await archive(project, false)).statusCode).toBe(200);
    expect((await inject('PATCH', `/api/tasks/${task.id}`, owner.token, { title: 'Changed' })).statusCode).toBe(200);
  });

  it('refuses to delete a project that is not archived, and refuses non-admins', async () => {
    const project = await newProject('Still active');
    const notArchived = await inject('DELETE', `/api/projects/${project.id}`, owner.token);
    expect(notArchived.statusCode).toBe(409);
    expect(notArchived.json<{ error: { code: string } }>().error.code).toBe('project_not_archived');

    await archive(project);
    expect((await inject('DELETE', `/api/projects/${project.id}`, member.token)).statusCode).toBe(403);
    expect(await t.identity.getProject(project.id)).not.toBeNull();
    expect((await inject('DELETE', '/api/projects/00000000-0000-4000-8000-000000000000', owner.token)).statusCode).toBe(404);
  });

  it.each(ACTIVE_RUN_STATUSES)('refuses while a run of the project is %s', async (status) => {
    const project = await newProject(`Busy ${status}`);
    const [agent] = await t.db<{ id: string }[]>`INSERT INTO agents (org_id, slug, name) VALUES (${orgId}, ${`busy-${status}`}, 'Busy') RETURNING id`;
    await t.db`INSERT INTO agent_runs (agent_id, org_id, acting_user_id, prompt, provider, status, project_id) VALUES (${agent!.id}, ${orgId}, ${owner.id}, 'work', 'claude', ${status}, ${project.id})`;
    await archive(project);
    const res = await inject('DELETE', `/api/projects/${project.id}`, owner.token);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json<{ error: { key?: string } }>().error.key).toBe('projectHasActiveRuns');
    expect(await t.identity.getProject(project.id)).not.toBeNull();
  });

  it('deletes an archived project: each module removes or unlinks its own data, usage stays, files go', async () => {
    const project = await newProject('Doomed');
    const keep = await newProject('Kept');
    const id = project.id;

    const repo = (await inject('POST', `/api/projects/${id}/repos`, owner.token, { name: 'web', source: 'acme/web' })).json<{ repo: ProjectRepo }>().repo;
    const task = (await inject('POST', '/api/tasks', owner.token, { projectId: id, title: 'Goes away' })).json<{ task: Task }>().task;
    expect((await inject('POST', `/api/tasks/${task.id}/comments`, owner.token, { body: 'also goes' })).statusCode).toBe(201);
    const otherTask = (await inject('POST', '/api/tasks', owner.token, { projectId: keep.id, title: 'Stays' })).json<{ task: Task }>().task;

    await t.db`INSERT INTO knowledge_docs (org_id, scope_kind, project_id, type, title, body, author_kind) VALUES (${orgId}, 'project', ${id}, 'note', 'Spec', 'body', 'user')`;
    await t.db`INSERT INTO knowledge_docs (org_id, scope_kind, project_id, type, title, body, author_kind) VALUES (${orgId}, 'project', ${keep.id}, 'note', 'Other spec', 'body', 'user')`;
    await t.db`INSERT INTO knowledge_project_settings (project_id, org_id) VALUES (${id}, ${orgId}) ON CONFLICT DO NOTHING`;
    await t.db`INSERT INTO knowledge_code_repos (repo_id, project_id, org_id) VALUES (${repo.id}, ${id}, ${orgId}) ON CONFLICT DO NOTHING`;

    const [agent] = await t.db<{ id: string }[]>`INSERT INTO agents (org_id, slug, name) VALUES (${orgId}, 'doomed-agent', 'Doer') RETURNING id`;
    const worktree = resolve(t.config.dataDir, 'workspaces', task.id);
    const runDir = resolve(t.config.dataDir, 'workspaces', 'runs', '11111111-1111-4111-8111-111111111111');
    const scratch = resolve(t.config.dataDir, 'workspaces', 'agents', agent!.id);
    const [run] = await t.db<{ id: string }[]>`
      INSERT INTO agent_runs (agent_id, org_id, acting_user_id, prompt, provider, status, project_id, cwd, context, usage)
      VALUES (${agent!.id}, ${orgId}, ${owner.id}, 'work', 'claude', 'succeeded', ${id}, ${worktree}, ${t.db.json({ projectId: id, taskId: task.id })}, ${t.db.json({ costUsd: 1.5 })})
      RETURNING id`;
    const [scratchRun] = await t.db<{ id: string }[]>`
      INSERT INTO agent_runs (agent_id, org_id, acting_user_id, prompt, provider, status, project_id, cwd)
      VALUES (${agent!.id}, ${orgId}, ${owner.id}, 'chat', 'claude', 'succeeded', ${id}, ${scratch}) RETURNING id`;
    await t.db`INSERT INTO agent_runs (agent_id, org_id, acting_user_id, prompt, provider, status, project_id, cwd)
      VALUES (${agent!.id}, ${orgId}, ${owner.id}, 'run', 'claude', 'succeeded', ${id}, ${runDir})`;
    await t.db`INSERT INTO agent_turn_usage (run_id, agent_id, org_id, user_id, turn, provider, input_tokens, cost_usd) VALUES (${run!.id}, ${agent!.id}, ${orgId}, ${owner.id}, 1, 'claude', 1200, 1.5)`;
    await t.db`INSERT INTO agent_permission_rules (org_id, project_id, kind, pattern) VALUES (${orgId}, ${id}, 'bash_prefix', 'npm test')`;
    await t.db`INSERT INTO agent_stop_rules (org_id, project_id, label, pattern) VALUES (${orgId}, ${id}, 'No force push', 'git push --force')`;
    await t.db`INSERT INTO agent_egress_projects (org_id, project_id) VALUES (${orgId}, ${id})`;
    await t.db`INSERT INTO agent_autonomy_levels (org_id, scope, scope_id, level) VALUES (${orgId}, 'project', ${id}, 'auto')`;

    const [channel] = await t.db<{ id: string }[]>`INSERT INTO chat_channels (org_id, project_id, kind, name, created_by) VALUES (${orgId}, ${id}, 'public', 'doomed-room', ${owner.id}) RETURNING id`;
    const [workflow] = await t.db<{ id: string }[]>`INSERT INTO workflows (org_id, project_id, slug, name, graph) VALUES (${orgId}, ${id}, 'doomed-flow', 'Flow', '{}'::jsonb) RETURNING id`;
    const [wfRun] = await t.db<{ id: string }[]>`
      INSERT INTO workflow_runs (workflow_id, workflow_version, org_id, project_id, started_by_kind) VALUES (${workflow!.id}, 1, ${orgId}, ${id}, 'user') RETURNING id`;
    await t.db`INSERT INTO workflow_gate_rules (org_id, project_id, rules) VALUES (${orgId}, ${id}, '{}'::jsonb)`;
    const [automation] = await t.db<{ id: string }[]>`
      INSERT INTO automations (org_id, project_id, name, trigger_kind, trigger, owner_id)
      VALUES (${orgId}, ${id}, 'Nightly', 'schedule', ${t.db.json({ kind: 'schedule', cron: '0 3 * * *' })}, ${owner.id}) RETURNING id`;
    await t.db`
      INSERT INTO automation_integrations (org_id, slug, settings) VALUES (${orgId}, 'sentry', ${t.db.json({
        projects: [
          { projectId: id, sentryProject: 'web' },
          { projectId: keep.id, sentryProject: 'api' },
        ],
      })})`;

    for (const dir of [worktree, runDir, scratch, join(t.config.dataDir, 'repos', repo.id), join(t.config.dataDir, 'repos', id)]) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'README.md'), 'x');
    }

    expect((await archive(project)).statusCode).toBe(200);
    const deleted = t.bus.waitFor('project.deleted', (p) => p.projectId === id);
    const res = await inject('DELETE', `/api/projects/${id}`, owner.token);
    expect(res.statusCode, res.body).toBe(200);
    expect(await deleted).toEqual({ orgId, projectId: id });

    expect(await t.identity.getProject(id)).toBeNull();
    expect(await count('project_repos WHERE project_id = $1', id)).toBe(0);
    expect(await count('tasks WHERE project_id = $1', id)).toBe(0);
    expect(await count('task_comments WHERE task_id = $1', task.id)).toBe(0);
    expect(await count('task_activity WHERE task_id = $1', task.id)).toBe(0);
    expect(await count('task_boards WHERE project_id = $1', id)).toBe(0);
    expect(await count('tasks WHERE id = $1', otherTask.id)).toBe(1);
    expect(await count('knowledge_docs WHERE project_id = $1', id)).toBe(0);
    expect(await count('knowledge_docs WHERE project_id = $1', keep.id)).toBe(1);
    expect(await count('knowledge_project_settings WHERE project_id = $1', id)).toBe(0);
    expect(await count('knowledge_code_repos WHERE project_id = $1', id)).toBe(0);
    expect(await count('agent_permission_rules WHERE project_id = $1', id)).toBe(0);
    expect(await count('agent_stop_rules WHERE project_id = $1', id)).toBe(0);
    expect(await count('agent_egress_projects WHERE project_id = $1', id)).toBe(0);
    expect(await count(`agent_autonomy_levels WHERE scope = 'project' AND scope_id = $1`, id)).toBe(0);
    const [keptRun] = await t.db<{ projectId: string | null; context: Record<string, unknown>; usage: unknown }[]>`SELECT project_id, context, usage FROM agent_runs WHERE id = ${run!.id}`;
    expect(keptRun).toEqual({ projectId: null, context: { taskId: task.id }, usage: { costUsd: 1.5 } });
    expect(await count('agent_turn_usage WHERE run_id = $1 AND cost_usd = 1.5 AND input_tokens = 1200', run!.id)).toBe(1);
    expect(await count('agent_runs WHERE id = $1', scratchRun!.id)).toBe(1);
    expect(await t.db`SELECT project_id FROM chat_channels WHERE id = ${channel!.id}`).toEqual([{ projectId: null }]);
    expect(await t.db`SELECT project_id FROM workflows WHERE id = ${workflow!.id}`).toEqual([{ projectId: null }]);
    expect(await t.db`SELECT project_id FROM workflow_runs WHERE id = ${wfRun!.id}`).toEqual([{ projectId: null }]);
    expect(await count('workflow_gate_rules WHERE project_id = $1', id)).toBe(0);
    expect(await t.db`SELECT project_id FROM automations WHERE id = ${automation!.id}`).toEqual([{ projectId: null }]);
    const [sentry] = await t.db<{ settings: { projects: unknown } }[]>`SELECT settings FROM automation_integrations WHERE org_id = ${orgId} AND slug = 'sentry'`;
    expect(sentry!.settings.projects).toEqual([{ projectId: keep.id, sentryProject: 'api' }]);
    expect(existsSync(worktree)).toBe(false);
    expect(existsSync(runDir)).toBe(false);
    expect(existsSync(join(t.config.dataDir, 'repos', repo.id))).toBe(false);
    expect(existsSync(join(t.config.dataDir, 'repos', id))).toBe(false);
    expect(existsSync(scratch)).toBe(true);
    const [audit] = await t.db<{ action: string; target: string; data: unknown }[]>`SELECT action, target, data FROM audit_log WHERE action = 'project.deleted' AND target = ${id}`;
    expect(audit).toMatchObject({ action: 'project.deleted', target: id });
    expect(JSON.stringify(audit!.data ?? {})).not.toContain('Doomed');
  });
});
