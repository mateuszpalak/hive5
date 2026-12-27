import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { orgSetupResponseSchema, type AuthTokenResponse, type CatalogItem, type OrgSetup } from '@hive/contracts';
import type { ServiceRegistry } from '../../../sdk.ts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { writeFakePlugins } from '../../../../test/fake-provider.ts';
import { missingSteps } from '../setup-status.ts';
import { buildHiveTools } from '../tools.ts';
import { createLogger } from '../../../core/logger.ts';

const SILENT_LOG = createLogger({ level: 'silent' });

const base: Omit<OrgSetup, 'missing'> = {
  role: 'owner',
  devices: [{ name: 'Laptop', online: true, preferred: true }],
  aiAccounts: [{ provider: 'claude', connected: true, account: 'a@example.com', fiveHourUsedPercent: 10 }],
  installed: [{ kind: 'provider', slug: 'claude', name: 'Claude', version: '0.1.0', enabled: true, updateAvailable: false }],
  modulesOff: [],
  projects: ['Web'],
  people: 3,
  agents: [
    { name: 'Guide', builtIn: true },
    { name: 'Reviewer', builtIn: false },
  ],
};

describe('missingSteps', () => {
  it('is empty when everything is set up', () => {
    expect(missingSteps(base)).toEqual([]);
  });

  it('lists what a fresh organization lacks, in setup order', () => {
    expect(missingSteps({ ...base, devices: [], aiAccounts: [], installed: [], projects: [], people: 1, agents: [{ name: 'Guide', builtIn: true }] })).toEqual([
      'project',
      'device',
      'ai_provider',
      'agents',
      'team',
    ]);
  });

  it('tells an offline device from a missing one and a missing account from a missing provider', () => {
    expect(missingSteps({ ...base, devices: [{ name: 'Laptop', online: false, preferred: true }], aiAccounts: [{ ...base.aiAccounts[0]!, connected: false }] })).toEqual([
      'device_online',
      'ai_account',
    ]);
  });
});

describe('get_setup_status tool', () => {
  it('is offered when the run can read the setup, and returns hints for the missing steps', async () => {
    const tools = buildHiveTools({
      services: { optional: () => undefined } as unknown as ServiceRegistry,
      log: SILENT_LOG,
      agent: { id: 'agent1', name: 'Guide', orgId: 'org', ownerId: null, authorId: null, knowledgeScope: { kind: 'org' } },
      orgId: 'org',
      actingUserId: 'u1',
      runId: 'r1',
      context: {},
      requestApproval: async () => ({ approved: false, status: 'cancelled', comment: null, decidedBy: null }),
      setupStatus: async () => ({ ...base, devices: [], missing: ['device'] }),
    });
    const tool = tools.find((t) => t.name === 'get_setup_status');
    expect(tool?.readOnly).toBe(true);
    const res = await tool!.handler(tool!.inputSchema.parse({}), { orgId: 'org', actingUserId: 'u1' });
    expect(res.content).toMatchObject({ missing: ['device'], nextSteps: [{ step: 'device', hint: expect.stringContaining('Settings → Connections → Devices') }] });
  });
});

describe('GET /api/agents/setup-status', () => {
  let t: TestApp;
  let owner: AuthTokenResponse;
  let member: AuthTokenResponse;
  let pluginsDir: string;
  let catalogDir: string;

  beforeAll(async () => {
    pluginsDir = await writeFakePlugins();
    catalogDir = await mkdtemp(join(tmpdir(), 'hive-plq685-'));
    t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir } });
    owner = await t.login('owner685@example.com', 'Ola Owner');
    member = await t.login('member685@example.com', 'Max Member');
    const installation = { id: 'i', orgId: 'o', kind: 'provider' as const, slug: 'claude', version: '0.1.0', enabled: true, settings: {}, installedBy: owner.user.id, installedAt: '', updatedAt: '' };
    const claude: CatalogItem = {
      kind: 'provider',
      slug: 'claude',
      name: 'Claude',
      description: '',
      author: 'Hive5',
      icon: null,
      category: 'ai',
      latestVersion: '0.1.0',
      versions: ['0.1.0'],
      source: 'builtin',
      installed: installation,
      updateAvailable: false,
    };
    t.services.provide('marketplace', {
      list: async () => [claude, { ...claude, kind: 'skill', slug: 'review', name: 'Review', installed: null }],
      install: async () => installation,
      uninstall: async () => {},
      getInstalled: async () => [installation],
      getInstalledItem: async () => null,
    } as never);
  });

  afterAll(async () => {
    await t?.close();
    await rm(pluginsDir, { recursive: true, force: true });
    await rm(catalogDir, { recursive: true, force: true });
  });

  it("returns the caller's own setup and what is missing", async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/agents/setup-status', headers: t.bearer(member.token) });
    expect(res.statusCode).toBe(200);
    const { status } = orgSetupResponseSchema.parse(res.json());
    expect(status.role).toBe('member');
    expect(status.people).toBe(2);
    expect(status.installed).toEqual([{ kind: 'provider', slug: 'claude', name: 'Claude', version: '0.1.0', enabled: true, updateAvailable: false }]);
    expect(status.aiAccounts.map((a) => a.provider)).toEqual(['claude']);
    expect(status.missing).toEqual(expect.arrayContaining(['project', 'device', 'ai_account', 'agents']));
    expect(status.missing).not.toContain('team');
  });

  it('needs a signed-in member', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/agents/setup-status' })).statusCode).toBe(401);
  });
});
