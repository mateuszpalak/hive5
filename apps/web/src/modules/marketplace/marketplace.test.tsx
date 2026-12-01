import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { z } from 'zod';
import { AutomationSummary, ContentView, parseCatalogJson, stripFrontmatter, WorkflowSteps } from './ContentView';
import { PlanList } from './InstallDialog';
import { filterItems, isEmojiIcon, planSummary, pluralElements, slugify } from './lib';
import { initialEditorState, toInput, validateEditor } from './OrgItemEditor';
import { settingsPatch } from './SettingsForm';
import type { CatalogItemDetail, CatalogItemView, PlanStepView, SettingsFieldView } from './types';

const item = (over: Partial<CatalogItemView>): CatalogItemView => ({
  kind: 'skill',
  slug: 'x',
  name: 'X',
  description: '',
  author: 'Hive5',
  icon: null,
  category: 'general',
  tags: [],
  latestVersion: '1.0.0',
  versions: ['1.0.0'],
  source: 'builtin',
  installed: null,
  updateAvailable: false,
  installable: true,
  codeAvailable: null,
  ...over,
});

describe('lib', () => {
  it('slugifies Polish names', () => {
    expect(slugify('Zażółć gęślą jaźń - Łódź!')).toBe('zazolc-gesla-jazn-lodz');
    expect(slugify('  Code Review  ')).toBe('code-review');
  });

  it('filters items by every term without diacritics', () => {
    const items = [item({ slug: 'a', name: 'Przegląd bezpieczeństwa', tags: ['owasp'] }), item({ slug: 'b', name: 'Planowanie' })];
    expect(filterItems(items, 'przeglad owasp').map((i) => i.slug)).toEqual(['a']);
    expect(filterItems(items, '')).toHaveLength(2);
    expect(filterItems(items, 'python')).toEqual([]);
  });

  it('pluralizes elements in Polish', () => {
    expect([1, 2, 4, 5, 12, 22, 25].map(pluralElements)).toEqual(['1 element', '2 elementy', '4 elementy', '5 elementów', '12 elementów', '22 elementy', '25 elementów']);
  });

  it('detects emoji icons', () => {
    expect(isEmojiIcon('🔍')).toBe(true);
    expect(isEmojiIcon('github')).toBe(false);
    expect(isEmojiIcon(null)).toBe(false);
  });

  it('groups plan steps', () => {
    const steps: PlanStepView[] = [
      { kind: 'skill', slug: 'a', name: 'A', version: '1.0.0', action: 'install', fromVersion: null, requiredBy: { kind: 'agent', slug: 'r' } },
      { kind: 'skill', slug: 'b', name: 'B', version: '1.1.0', action: 'update', fromVersion: '1.0.0', requiredBy: { kind: 'agent', slug: 'r' } },
      { kind: 'agent', slug: 'r', name: 'R', version: '1.0.0', action: 'install', fromVersion: null, requiredBy: null },
    ];
    const s = planSummary(steps);
    expect(s.install.map((x) => x.slug)).toEqual(['a', 'r']);
    expect(s.update.map((x) => x.slug)).toEqual(['b']);
    render(<PlanList steps={steps} />);
    expect(screen.getByText('Zostanie zainstalowane (2)')).toBeTruthy();
    expect(screen.getAllByText(/wymagany przez r/)).toHaveLength(2);
    expect(screen.getByText('Zostanie zaktualizowane (1)')).toBeTruthy();
  });
});

describe('settings form', () => {
  const fields: SettingsFieldView[] = [
    { key: 'token', label: 'Token', type: 'secret', required: true },
    { key: 'repo', label: 'Repo', type: 'string', required: false },
    { key: 'push', label: 'Push', type: 'boolean', required: false, default: true },
  ];

  it('sends only changed values and secrets that were typed or cleared', () => {
    expect(settingsPatch(fields, { repo: 'a/b' }, {})).toEqual({});
    expect(settingsPatch(fields, { repo: 'a/b' }, { token: '', repo: 'a/b' })).toEqual({});
    expect(settingsPatch(fields, { repo: 'a/b' }, { token: 'sekret', repo: 'c/d' })).toEqual({ token: 'sekret', repo: 'c/d' });
    expect(settingsPatch(fields, { repo: 'a/b' }, { token: null, repo: '' })).toEqual({ token: null, repo: null });
    expect(settingsPatch(fields, {}, { push: true })).toEqual({});
    expect(settingsPatch(fields, {}, { push: false })).toEqual({ push: false });
  });
});

describe('org item editor', () => {
  it('validates required fields for skills', () => {
    const s = { ...initialEditorState('skill'), name: 'Mój skill' };
    expect(validateEditor('skill', s)).toEqual({ description: expect.any(String) });
    expect(validateEditor('skill', { ...s, description: 'Kiedy…' })).toEqual({});
    expect(validateEditor('guideline', { ...initialEditorState('guideline'), name: '' }).name).toBeTruthy();
    expect(validateEditor('skill', { ...s, description: 'x', slug: 'Zły slug', slugTouched: true }).slug).toBeTruthy();
  });

  it('maps the form to the API input', () => {
    const s = { ...initialEditorState('guideline'), name: ' Kotlin ', description: 'Zasady', tags: 'kotlin, android ,', appliesTo: 'kotlin', content: '# K' };
    expect(toInput('guideline', s)).toEqual({
      name: 'Kotlin',
      description: 'Zasady',
      category: 'guidelines',
      tags: ['kotlin', 'android'],
      icon: null,
      content: '# K',
      guideline: { appliesTo: ['kotlin'] },
    });
  });
});

describe('content view', () => {
  it('strips SKILL.md frontmatter', () => {
    expect(stripFrontmatter('---\nname: a\ndescription: "Opis: b"\n---\n\n# T')).toEqual({ meta: { name: 'a', description: 'Opis: b' }, body: '\n# T' });
    expect(stripFrontmatter('# T').body).toBe('# T');
  });

  it('renders workflow steps with gates and branches', () => {
    const json = JSON.stringify({
      nodes: [
        { id: 's', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start' } },
        { id: 'p', type: 'agent', position: { x: 0, y: 1 }, data: { label: 'Plan', agentSlug: 'tech-planner', instruction: 'x' } },
        { id: 'g', type: 'approval', position: { x: 0, y: 2 }, data: { label: 'Akceptacja planu', approvers: 'project_admins', criteria: 'Plan OK.' } },
        { id: 'e', type: 'end', position: { x: 0, y: 3 }, data: { label: 'Koniec' } },
      ],
      edges: [
        { id: '1', source: 's', target: 'p' },
        { id: '2', source: 'p', target: 'g' },
        { id: '3', source: 'g', target: 'e', condition: 'approved' },
        { id: '4', source: 'g', target: 'p', condition: 'rejected' },
      ],
    });
    render(<WorkflowSteps json={json} />);
    expect(screen.getByText('Akceptacja planu')).toBeTruthy();
    expect(screen.getByText('tech-planner')).toBeTruthy();
    expect(screen.getByText(/administratorzy projektu/)).toBeTruthy();
    expect(screen.getByText('odrzucenie → Plan')).toBeTruthy();
  });

  it('summarizes automations', () => {
    render(
      <AutomationSummary
        json={JSON.stringify({
          trigger: { kind: 'schedule', cron: '0 9 * * *' },
          actions: [{ kind: 'run_agent', agentSlug: 'team-digest', instruction: 'Digest' }],
          settings: [{ key: 'channelId', label: 'Kanał', required: true }],
        })}
      />,
    );
    expect(screen.getByText('Harmonogram: 0 9 * * * (Europe/Warsaw)')).toBeTruthy();
    expect(screen.getByText('1. Uruchom agenta')).toBeTruthy();
    expect(screen.getByText('Przy włączaniu podasz: Kanał *.')).toBeTruthy();
  });

  it('shows a message instead of crashing on a workflow.json of the wrong shape', () => {
    for (const json of ['{bad', 'null', '[]', '{}', JSON.stringify({ nodes: 'x', edges: [] }), JSON.stringify({ nodes: [{ id: 's', type: 'start', data: { label: 'S' } }], edges: [] })]) {
      const { unmount } = render(<WorkflowSteps json={json} />);
      expect(screen.getByText('Niepoprawny workflow.json'), json).toBeTruthy();
      unmount();
    }
  });

  it('shows a message instead of crashing on an automation.json of the wrong shape', () => {
    for (const json of ['{bad', '"x"', '{}', JSON.stringify({ trigger: 'daily', actions: [] }), JSON.stringify({ trigger: { kind: 'schedule' }, actions: [{ agentSlug: 'x' }] })]) {
      const { unmount } = render(<AutomationSummary json={json} />);
      expect(screen.getByText('Niepoprawny automation.json'), json).toBeTruthy();
      unmount();
    }
  });

  it('labels an automation setting without a label by its key', () => {
    render(<AutomationSummary json={JSON.stringify({ trigger: { kind: 'event', event: 'task.created' }, actions: [], settings: [{ key: 'channelId', required: true }] })} />);
    expect(screen.getByText('Przy włączaniu podasz: channelId *.')).toBeTruthy();
  });

  it('parses catalog JSON against a schema', () => {
    const schema = z.object({ a: z.number() });
    expect(parseCatalogJson('{"a":1}', schema)).toEqual({ a: 1 });
    expect(parseCatalogJson('{"a":"1"}', schema)).toBeNull();
    expect(parseCatalogJson('{a:1}', schema)).toBeNull();
  });

  it('leaves out app and agent manifest fields of the wrong type', () => {
    const detail = (over: Partial<CatalogItemDetail>): CatalogItemDetail => ({
      ...item({}),
      version: '1.0.0',
      manifest: {},
      sha256: '',
      entry: null,
      content: null,
      files: [],
      dependencies: [],
      dependents: [],
      changelog: [],
      changelogSinceInstalled: [],
      orgItemId: null,
      ...over,
    });
    const app = render(<ContentView item={detail({ kind: 'app', manifest: { app: { tools: 'github_search', actions: ['github.comment'], models: [{ id: 1 }] } } })} />);
    expect(screen.getByText('github.comment')).toBeTruthy();
    expect(screen.queryByText('github_search')).toBeNull();
    app.unmount();
    render(<ContentView item={detail({ kind: 'agent', manifest: { agent: { role: { name: 'x' }, model: 'opus', permissions: 'full' } } })} />);
    expect(screen.getByText('opus')).toBeTruthy();
    expect(screen.getByText('pełne')).toBeTruthy();
  });
});
