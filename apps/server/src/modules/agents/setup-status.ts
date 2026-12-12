import { isGuideAgent, type Id, type OrgSetup, type OrgSetupResponse, type OrgSetupStep } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import * as repo from './repo.ts';

const PROJECT_LIMIT = 50;

async function aiAccounts(ctx: ModuleContext, userId: Id, providers: string[]): Promise<OrgSetup['aiAccounts']> {
  const service = ctx.services.optional('providers');
  if (!service) return [];
  return Promise.all(
    providers.map(async (provider) => {
      const [status, limits] = await Promise.all([service.status(userId, provider).catch(() => null), service.latestLimits([userId], provider).catch(() => new Map<Id, never>())]);
      const window = limits.get(userId)?.windows.find((w) => w.id === 'five_hour');
      return {
        provider,
        connected: status?.connected === true,
        account: status?.account?.email ?? null,
        fiveHourUsedPercent: typeof window?.usedPercent === 'number' ? window.usedPercent : null,
      };
    }),
  );
}

export function missingSteps(s: Omit<OrgSetup, 'missing'>): OrgSetupStep[] {
  const missing: OrgSetupStep[] = [];
  if (s.projects.length === 0) missing.push('project');
  if (s.devices.length === 0) missing.push('device');
  else if (!s.devices.some((d) => d.online)) missing.push('device_online');
  if (!s.installed.some((i) => i.kind === 'provider' && i.enabled)) missing.push('ai_provider');
  else if (!s.aiAccounts.some((a) => a.connected)) missing.push('ai_account');
  if (!s.agents.some((a) => !a.builtIn)) missing.push('agents');
  if (s.people <= 1) missing.push('team');
  return missing;
}

export async function setupStatus(ctx: ModuleContext, input: { orgId: Id; userId: Id }): Promise<OrgSetup> {
  const { orgId, userId } = input;
  const runners = ctx.services.optional('runners');
  const [role, devices, preferred, catalog, modulesOff, projects, people, agents] = await Promise.all([
    ctx.identity.getOrgRole(userId, orgId),
    runners ? runners.devicesOf(userId, orgId).catch(() => []) : [],
    runners ? runners.preferredDeviceOf(userId, orgId).catch(() => null) : null,
    ctx.services.optional('marketplace')?.list({ orgId }) ?? [],
    ctx.services.optional('modules')?.offIds(orgId) ?? [],
    ctx.db<{ name: string }[]>`SELECT name FROM projects WHERE org_id = ${orgId} AND archived_at IS NULL ORDER BY name LIMIT ${PROJECT_LIMIT}`,
    ctx.identity.orgMemberIds(orgId),
    repo.listAgents(ctx.db, orgId),
  ]);
  const installed = catalog
    .filter((i) => i.installed)
    .map((i) => ({ kind: i.kind, slug: i.slug, name: i.name, version: i.installed!.version, enabled: i.installed!.enabled, updateAvailable: i.updateAvailable }));
  const providers = installed.filter((i) => i.kind === 'provider' && i.enabled).map((i) => i.slug);
  const status: Omit<OrgSetup, 'missing'> = {
    role,
    devices: devices.map((d) => ({ name: d.name, online: d.online, preferred: d.id === preferred })),
    aiAccounts: await aiAccounts(ctx, userId, providers),
    installed,
    modulesOff: [...modulesOff],
    projects: projects.map((p) => p.name),
    people: people.length,
    agents: agents.map((a) => ({ name: a.name, builtIn: isGuideAgent(a) })),
  };
  return { ...status, missing: missingSteps(status) };
}

export function registerSetupStatusRoute(ctx: ModuleContext): void {
  const { app, auth } = ctx;
  app.get(
    '/setup-status',
    { preHandler: auth.requireOrgRole('member') },
    async (req) =>
      ({
        status: await setupStatus(ctx, { orgId: auth.org(req).id, userId: auth.user(req).id }),
      }) satisfies OrgSetupResponse,
  );
}
