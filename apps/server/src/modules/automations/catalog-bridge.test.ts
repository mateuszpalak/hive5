import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fromCatalogFile, parseCatalogAutomationFile, readCatalogAutomationManifest, settingsStillMissing, type CatalogAutomationFile } from './catalog-file.ts';
import { automationInputSchema } from './schemas.ts';

const CATALOG = resolve(import.meta.dirname, '../../../../../catalog/automations');
const PROJECT = '11111111-1111-4111-8111-111111111111';
const CHANNEL = '22222222-2222-4222-8222-222222222222';

function catalogFiles(): { slug: string; file: CatalogAutomationFile }[] {
  if (!existsSync(CATALOG)) return [];
  const out: { slug: string; file: CatalogAutomationFile }[] = [];
  for (const slug of readdirSync(CATALOG, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)) {
    for (const ver of readdirSync(join(CATALOG, slug))) {
      const path = join(CATALOG, slug, ver, 'automation.json');
      if (!existsSync(path)) continue;
      const read = parseCatalogAutomationFile(readFileSync(path, 'utf8'));
      if (!read.ok) throw new Error(`${slug}@${ver}: ${read.message}`);
      out.push({ slug, file: read.file });
    }
  }
  return out;
}

describe('catalog automations → automations', () => {
  it('fills settings, converts actions and reports missing required settings', () => {
    const file: CatalogAutomationFile = {
      trigger: { kind: 'webhook', source: 'sentry', event: 'issue.created' },
      settings: [
        { key: 'projectId', label: 'Projekt', required: true },
        { key: 'agent', required: false, default: 'bug-triager' },
      ],
      actions: [
        {
          id: 'task',
          kind: 'create_task',
          projectId: '{{settings.projectId}}',
          title: 'Fix: {{trigger.payload.issue.title}}',
          assignee: { kind: 'agent', slugOrId: '{{settings.agent}}' },
          dedupeKey: 'sentry:{{trigger.payload.issue.id}}',
        },
        { kind: 'run_workflow', workflowSlug: 'bugfix-sentry', context: { taskId: '{{actions.task.task.id}}' } },
        { kind: 'run_agent', agentSlug: 'digest', instruction: 'x', replyTo: { channelId: '{{settings.channel}}' }, noChangesMarker: 'BRAK_ZMIAN' },
        { kind: 'run_agent', agentSlug: 'hive5-guide', instruction: 'y', replyTo: { dm: 'owner' } },
        { kind: 'unknown_kind' },
      ],
    };
    const missing = fromCatalogFile(file, {}, { name: 'S', description: '', slug: 's' });
    expect(missing.missing).toEqual(['Projekt']);
    const { input, missing: none } = fromCatalogFile(file, { projectId: PROJECT }, { name: 'Sentry', description: 'd', slug: 'sentry-bugfix' });
    expect(none).toEqual([]);
    expect(input.projectId).toBe(PROJECT);
    expect(input.catalogSlug).toBe('sentry-bugfix');
    expect(input.actions).toEqual([
      {
        id: 'task',
        kind: 'create_task',
        projectId: PROJECT,
        title: 'Fix: {{trigger.payload.issue.title}}',
        assignee: { kind: 'agent', slugOrId: 'bug-triager' },
        dedupeKey: 'sentry:{{trigger.payload.issue.id}}',
      },
      { kind: 'run_workflow', workflowId: '', workflowSlug: 'bugfix-sentry', context: { taskId: '{{actions.task.task.id}}' }, taskId: '{{actions.task.task.id}}' },
      { kind: 'run_agent', agentId: '', agentSlug: 'digest', instruction: 'x', noChangesMarker: 'BRAK_ZMIAN' },
      { kind: 'run_agent', agentId: '', agentSlug: 'hive5-guide', instruction: 'y', replyToOwnerDm: true },
    ]);
    expect(automationInputSchema.safeParse(input).success).toBe(true);
  });

  it('every automation in catalog/ converts to a valid automation', () => {
    const files = catalogFiles();
    for (const { slug, file } of files) {
      const settings = Object.fromEntries(
        (file.settings ?? []).map((s) => [s.key, s.key.toLowerCase().includes('channel') ? CHANNEL : s.key.toLowerCase().includes('project') ? PROJECT : (s.default ?? 'x')]),
      );
      const { input, missing } = fromCatalogFile(file, settings, { name: slug, description: '', slug });
      expect(missing, slug).toEqual([]);
      const parsed = automationInputSchema.safeParse(input);
      expect(parsed.success, `${slug}: ${JSON.stringify(parsed.error?.issues)}`).toBe(true);
    }
  });
});

describe('parseCatalogAutomationFile', () => {
  it('reads a well-formed file', () => {
    const read = parseCatalogAutomationFile(JSON.stringify({ trigger: { kind: 'event', event: 'task.created' }, actions: [{ kind: 'post_message', body: 'x' }] }));
    expect(read).toEqual({ ok: true, file: { trigger: { kind: 'event', event: 'task.created' }, actions: [{ kind: 'post_message', body: 'x' }] } });
  });

  it('reports malformed files instead of throwing', () => {
    const bad = [
      '{not json',
      'null',
      '[]',
      JSON.stringify({ actions: [] }),
      JSON.stringify({ trigger: [], actions: [] }),
      JSON.stringify({ trigger: { kind: 'event' }, actions: [{ body: 'no kind' }] }),
      JSON.stringify({ trigger: { kind: 'event' }, actions: [], settings: [{ label: 'no key' }] }),
    ];
    for (const text of bad) {
      const read = parseCatalogAutomationFile(text);
      expect(read.ok, text).toBe(false);
      if (!read.ok) expect(read.message).toMatch(/^automation\.json /);
    }
  });
});

describe('readCatalogAutomationManifest', () => {
  it('reads the fields the bridge uses and keeps the rest', () => {
    const read = readCatalogAutomationManifest({ name: 'Digest', description: 'd', automation: { entry: 'automation.json' }, kind: 'automation' });
    expect(read).toEqual({ ok: true, manifest: { name: 'Digest', description: 'd', automation: { entry: 'automation.json' }, kind: 'automation' } });
    expect(readCatalogAutomationManifest({})).toEqual({ ok: true, manifest: {} });
  });

  it('reads every manifest in catalog/', () => {
    if (!existsSync(CATALOG)) return;
    for (const slug of readdirSync(CATALOG, { withFileTypes: true }).filter((d) => d.isDirectory())) {
      for (const ver of readdirSync(join(CATALOG, slug.name))) {
        const path = join(CATALOG, slug.name, ver, 'manifest.json');
        if (!existsSync(path)) continue;
        const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
        expect(readCatalogAutomationManifest(parsed).ok, path).toBe(true);
      }
    }
  });

  it('reports a manifest of the wrong shape instead of throwing', () => {
    for (const manifest of [null, 'x', [], { name: 3 }, { automation: 'automation.json' }, { automation: { entry: 7 } }, { automation: { entry: '' } }]) {
      const read = readCatalogAutomationManifest(manifest);
      expect(read.ok, JSON.stringify(manifest)).toBe(false);
      if (!read.ok) expect(read.message).toMatch(/^manifest has an unexpected shape/);
    }
  });
});

describe('settings that are still missing after an edit', () => {
  const load = (slug: string): CatalogAutomationFile => {
    const read = parseCatalogAutomationFile(readFileSync(join(CATALOG, slug, '0.1.0/automation.json'), 'utf8'));
    if (!read.ok) throw new Error(read.message);
    return read.file;
  };
  const installed = (file: CatalogAutomationFile) => {
    const { input, missing } = fromCatalogFile(file, {}, { name: 'x', description: '', slug: 'x' });
    return { missing, definition: { projectId: null, trigger: input.trigger, actions: input.actions } };
  };
  const project = '11111111-1111-4111-8111-111111111111';

  it('names the project until the action or the automation has one', () => {
    const file = load('sentry-bugfix');
    const { missing, definition } = installed(file);
    expect(missing).toHaveLength(1);
    expect(settingsStillMissing(file, missing, definition)).toEqual(missing);
    expect(settingsStillMissing(file, missing, { ...definition, projectId: project })).toEqual([]);
    const actions = definition.actions.map((a) => (a.kind === 'create_task' ? { ...a, projectId: project } : a));
    expect(settingsStillMissing(file, missing, { ...definition, actions })).toEqual([]);
  });

  it('names the channel until the reply goes to a channel or to the owner', () => {
    const file = load('daily-digest');
    const { missing, definition } = installed(file);
    const change = (over: object) => ({ ...definition, actions: definition.actions.map((a) => ({ ...a, ...over })) as typeof definition.actions });
    expect(settingsStillMissing(file, missing, change({ agentId: project, instruction: 'Other' }))).toEqual(missing);
    expect(settingsStillMissing(file, missing, change({ postToChannelId: project }))).toEqual([]);
    expect(settingsStillMissing(file, missing, change({ replyToOwnerDm: true }))).toEqual([]);
  });

  it('forgets a setting whose action was removed and keeps a filled one filled', () => {
    const file = load('sentry-bugfix');
    const { missing, definition } = installed(file);
    expect(settingsStillMissing(file, missing, { ...definition, actions: definition.actions.slice(1) })).toEqual([]);
    expect(settingsStillMissing(file, [], definition)).toEqual([]);
  });
});
