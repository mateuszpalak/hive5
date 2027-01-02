import { DEFAULT_DEVICE_SANDBOX, contractIssues, deviceReviewResultSchemas, parseRunnerTarget, roleAtLeast, runnerJobSandbox, type RunnerJudgeOutcome, type RunnersService } from '@hive/contracts';
import { DeviceRequestError } from '../../sdk.ts';
import { checkInBrowser, offersBrowser } from './browser.ts';
import { commandCheckDevice, runCommandChecks } from './command-checks.ts';
import { jobEnvironment, runEnvironment } from './environments.ts';
import type { RunnersRuntime } from './runtime.ts';

const REVIEW_GIT_TIMEOUT_MS = 120_000;

export function createRunnersService(rt: RunnersRuntime): RunnersService {
  const { ctx, repo, hub } = rt;
  return {
    supportsFeature: (deviceId, feature) => hub.supportsFeature(deviceId, feature),
    releaseRun: (deviceId, runId) => hub.releaseRun(deviceId, runId),
    freeSlots: (deviceId) => hub.freeSlots(deviceId),
    async resolveDevice(userId, orgId, target) {
      const parsed = parseRunnerTarget(target);
      if (!parsed || parsed.kind === 'server') return null;
      const own = await repo.ownIn(orgId, userId);
      if (parsed.kind === 'device') {
        const d = own.find((x) => x.id === parsed.deviceId);
        return d ? { deviceId: d.id, online: hub.isOnline(d.id) } : null;
      }
      const mine = own.filter((d) => d.myDevice !== false);
      const pick = mine.find((d) => hub.isOnline(d.id)) ?? mine[0];
      return pick ? { deviceId: pick.id, online: hub.isOnline(pick.id) } : null;
    },
    preferredDeviceOf: (userId, orgId) => repo.preferred(orgId, userId),
    deviceRunner(deviceId) {
      const runner = hub.runnerFor(deviceId);
      return {
        ...runner,
        start: async (job, sink) => {
          if (!(await repo.withActiveOwner([deviceId])).has(deviceId)) {
            hub.disconnect(deviceId);
            throw new DeviceRequestError('The device is no longer connected to this organization');
          }
          const d = await repo.get(deviceId);
          const environment = d ? await jobEnvironment(rt, d, job) : null;
          return runner.start({ ...job, ...(environment ? { environment } : {}), sandbox: runnerJobSandbox(d?.sandbox ?? DEFAULT_DEVICE_SANDBOX) }, sink);
        },
      };
    },
    runEnvironment: (runId) => runEnvironment(rt, runId),
    offersBrowser: (runId) => offersBrowser(rt, runId),
    checkInBrowser: (runId, request) => checkInBrowser(rt, runId, request),
    commandCheckDevice: (runId) => commandCheckDevice(rt, runId),
    runCommandChecks: (runId, names, files) => runCommandChecks(rt, runId, names, files),
    environmentTrial: (orgId, repoId) => rt.environments.trial(orgId, repoId),
    async judge(input) {
      const own = (await repo.ownIn(input.orgId, input.userId)).filter((d) => d.myDevice !== false && hub.isOnline(d.id));
      if (!own.length) return { ok: false, reason: 'no_device' };
      const able = own.filter((d) => hub.supportsFeature(d.id, 'judge'));
      if (!able.length) return { ok: false, reason: 'outdated', code: 'outdated', error: 'Your device runs an older Hive5 app; update it' };
      let last: RunnerJudgeOutcome = { ok: false, reason: 'no_device' };
      for (const d of able) {
        const answer = await hub.judge(
          d.id,
          { provider: 'claude', ...(input.model ? { model: input.model } : {}), system: input.system, prompt: input.prompt, timeoutMs: input.timeoutMs },
          input.signal,
        );
        if (answer.ok) return { ok: true, text: answer.text, model: answer.model, deviceId: d.id };
        last = { ok: false, reason: answer.code === 'offline' ? 'no_device' : 'error', code: answer.code, error: answer.error };
        if (answer.code !== 'busy' && answer.code !== 'offline') break;
      }
      return last;
    },
    async providerLogins(userId, provider) {
      const rows = await repo.providerLoginsOf(userId);
      return rows.map((d) => {
        const r = d.providerLogins?.[provider];
        const account = r && (r.email || r.plan) ? { ...(r.email ? { email: r.email } : {}), ...(r.plan ? { plan: r.plan } : {}) } : undefined;
        return {
          deviceId: d.id,
          name: d.name,
          online: hub.isOnline(d.id),
          loggedIn: typeof r?.loggedIn === 'boolean' ? r.loggedIn : null,
          ...(account ? { account } : {}),
          ...(r?.error ? { error: r.error } : {}),
          checkedAt: r?.checkedAt ?? null,
        };
      });
    },
    async devicesOf(userId, orgId) {
      const own = await repo.ownIn(orgId, userId);
      return own.map((d) => ({ id: d.id, name: d.name, online: hub.isOnline(d.id), myDevice: d.myDevice !== false }));
    },
    async runRunnerDevices(userId, orgId) {
      const own = await repo.ownIn(orgId, userId);
      return own.map((d) => {
        const online = hub.isOnline(d.id);
        return {
          id: d.id,
          ownerId: d.ownerId,
          online,
          myDevice: d.myDevice !== false,
          sandboxEnabled: (d.sandbox ?? DEFAULT_DEVICE_SANDBOX).enabled,
          sandboxKind: online ? (hub.sandboxStatusOf(d.id)?.kind ?? null) : null,
          networkRestriction: online ? hub.supportsFeature(d.id, 'egress_proxy') : null,
        };
      });
    },
    async visibleDevices(userId, orgId) {
      const role = await ctx.auth.getOrgRole(userId, orgId);
      if (!role) return [];
      const list = await repo.listVisible(orgId, userId, roleAtLeast(role, 'admin'));
      return list.map((d) => ({ id: d.id, name: d.name, online: hub.isOnline(d.id), ownerId: d.ownerId }));
    },
    async reviewGit(deviceId, request, timeoutMs = REVIEW_GIT_TIMEOUT_MS) {
      const raw = await hub.reviewGit(deviceId, request, timeoutMs);
      const parsed = deviceReviewResultSchemas[request.op].safeParse(raw);
      if (!parsed.success) {
        ctx.log.warn({ deviceId, op: request.op, issues: contractIssues(parsed.error) }, 'dropped an invalid review.git answer from a runner');
        throw new Error('The device sent an invalid answer');
      }
      return parsed.data as never;
    },
  };
}
