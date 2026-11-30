import { defineAppPlugin, type AppContext } from '@hive/plugin-sdk';
import { LinearClient, LinearError } from './client.ts';
import { stateForStatus, toTaskFields } from './mapping.ts';
import { linearSettingsFields, linearSettingsSchema, parseTeams, type LinearSettings } from './settings.ts';
import type { ActionCheck, AppPoller } from './extensions.ts';
import { issueDedupeKey, linearPollers } from './polling.ts';
import { clientFor, linearActionChecks, linearActions, linearTools } from './tools.ts';
import type { LinearAppPlugin, LinearState, LinearTaskSync } from './types.ts';
import { issueFromWebhook, parseLinearWebhook, verifyLinearSignature } from './webhook.ts';

const STATES_TTL_MS = 10 * 60_000;

export default defineAppPlugin<LinearSettings>((host) => {
  /** team id/key → workflow states (cached; states rarely change). */
  const statesCache = new Map<string, { at: number; states: LinearState[] }>();

  async function teamStates(client: LinearClient, team: string): Promise<LinearState[]> {
    const hit = statesCache.get(team);
    if (hit && Date.now() - hit.at < STATES_TTL_MS) return hit.states;
    const states = await client.teamStates(team);
    statesCache.set(team, { at: Date.now(), states });
    return states;
  }

  const taskSync: LinearTaskSync = {
    version: 1,
    listIssues: (ctx, opts) => clientFor(ctx).listIssues(ctx.settings.team, opts),
    getIssue: (ctx, id) => clientFor(ctx).getIssue(id),
    toTaskFields,
    verifyWebhook: (settings, req, now) => verifyLinearSignature(settings.webhookSecret, req, now),
    parseWebhook: parseLinearWebhook,
    issueFromWebhook,
    async setIssueStatus(ctx, input) {
      const client = clientFor(ctx);
      let team = input.teamId;
      if (!team) {
        const issue = await client.getIssue(input.issueId);
        team = issue?.team?.id ?? null;
      }
      if (!team) return null;
      const state = stateForStatus(await teamStates(client, team), input.status, input.columnName, ctx.settings.statusMapping);
      if (!state) return null;
      await client.updateIssue(input.issueId, { stateId: state.id });
      return state;
    },
    addComment: (ctx, input) => clientFor(ctx).createComment(input.issueId, input.body),
  };

  const plugin: LinearAppPlugin & { actionChecks: Record<string, ActionCheck<LinearSettings>>; pollers: Record<string, AppPoller<LinearSettings>> } = {
    slug: 'linear',
    name: 'Linear',
    settingsSchema: linearSettingsSchema,
    settingsFields: linearSettingsFields,

    async testConnection(ctx: AppContext<LinearSettings>) {
      try {
        const client = clientFor(ctx);
        const viewer = await client.viewer();
        const teams = await client.teams();
        const { ids, keys } = parseTeams(ctx.settings.team);
        const missing = [
          ...ids.filter((id) => !teams.some((t) => t.id === id)),
          ...keys.filter((k) => !teams.some((t) => t.key.toUpperCase() === k)),
        ];
        if (missing.length) {
          return { ok: false, message: `Połączono jako ${viewer.name}, ale nie znaleziono zespołu: ${missing.join(', ')}` };
        }
        return { ok: true, message: `Połączono z ${viewer.organization.name} jako ${viewer.name} (${viewer.email})` };
      } catch (err) {
        return { ok: false, message: err instanceof LinearError ? err.message : `Błąd połączenia: ${(err as Error).message}` };
      }
    },

    tools: (ctx) => linearTools(ctx),
    actions: linearActions,
    actionChecks: linearActionChecks,
    pollers: linearPollers,

    webhook: {
      verify: (ctx, req) => verifyLinearSignature(ctx.settings.webhookSecret, req),
      async handle(_ctx, req) {
        const parsed = parseLinearWebhook(req.body ?? req.rawBody);
        if (!parsed) return [];
        const issue = issueFromWebhook(parsed);
        return [
          {
            event: parsed.event,
            payload: {
              action: parsed.action,
              type: parsed.type,
              url: parsed.url,
              data: parsed.data,
              ...(issue ? { issue: { id: issue.id, identifier: issue.identifier, title: issue.title, url: issue.url, state: issue.state?.name ?? null } } : {}),
              via: 'webhook',
              ...(issue ? { external: { kind: 'linear', id: issue.identifier, url: issue.url } } : {}),
              ...(issue && (parsed.action === 'create' || parsed.action === 'update' || parsed.action === 'remove')
                ? { dedupeKey: issueDedupeKey(issue.id, parsed.action, issue.updatedAt) }
                : {}),
            },
          },
        ];
      },
    },

    // Periodic pull into the task board is scheduled by the Hive tasks module through `taskSync`
    // (it owns the task tables), so the plugin declares no generic sync jobs.
    syncJobs: [],

    taskSync,

    async dispose() {
      statesCache.clear();
      host.log.debug({}, 'linear plugin disposed');
    },
  };
  return plugin;
});
