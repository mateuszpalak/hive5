import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readVerifiedManifest } from '@hive/plugin-sdk/node';
import { parseMapping, projectRefsFor, projectRefsSplit, repoRefsFor, toTaskFields } from '../0.1.0/mapping.ts';
import { linearSettingsFields, linearSettingsSchema } from '../0.1.0/settings.ts';
import type { LinearIssueSnapshot } from '../0.1.0/types.ts';

const issue = (over: Partial<LinearIssueSnapshot> = {}): LinearIssueSnapshot => ({
  id: 'i1',
  identifier: 'ENG-1',
  title: 'T',
  description: '',
  priority: 0,
  url: 'https://linear.app/x/issue/ENG-1',
  createdAt: null,
  updatedAt: null,
  archivedAt: null,
  dueDate: null,
  state: null,
  team: { id: 'team-1', key: 'ENG', name: 'Engineering' },
  project: { id: 'lp-1', name: 'Website' },
  labels: ['Płatności', 'backend'],
  assignee: null,
  ...over,
});

describe('linear mapping (PLQ-456, D36)', () => {
  it('ships a valid manifest with the repository mapping setting', async () => {
    const { manifest } = await readVerifiedManifest(join(import.meta.dirname, '../0.1.0'));
    expect(manifest).toMatchObject({ kind: 'app', slug: 'linear', version: '0.1.0' });
    expect(linearSettingsFields.map((f) => f.key)).toContain('repoMapping');
    expect(linearSettingsSchema.parse({ apiKey: 'k', team: 'ENG' }).repoMapping).toBe('');
  });

  it('parses label prefixes before the pair separator', () => {
    expect(parseMapping('etykieta:Płatności => platforma/platnosci, label: Bugs => web, ENG => api')).toEqual([
      { from: 'Płatności', to: 'platforma/platnosci', label: true },
      { from: 'Bugs', to: 'web', label: true },
      { from: 'ENG', to: 'api', label: false },
    ]);
  });

  it('orders references: Linear project, label, team; then * and defaultProject', () => {
    const settings = { projectMapping: 'ENG => team-slug, etykieta:Płatności => platforma, Website => web, * => any', defaultProject: 'def' };
    expect(projectRefsSplit(issue(), settings)).toEqual({ mapped: ['web', 'platforma', 'team-slug'], fallback: ['any', 'def'] });
    expect(projectRefsFor(issue(), settings)).toEqual(['web', 'platforma', 'team-slug', 'any', 'def']);
    // a label pair does not match a team or project of the same name
    expect(projectRefsSplit(issue({ labels: [], project: null }), { projectMapping: 'etykieta:ENG => x', defaultProject: '' })).toEqual({ mapped: [], fallback: [] });
  });

  it('maps labels to repositories in label order', () => {
    expect(repoRefsFor(issue(), 'backend => api, Płatności => payments, frontend => web')).toEqual(['payments', 'api']);
    expect(repoRefsFor(issue({ labels: [] }), 'backend => api')).toEqual([]);
  });

  it('task fields carry split references and repository references', () => {
    const settings = linearSettingsSchema.parse({ apiKey: 'k', team: 'ENG', projectMapping: 'Website => web', defaultProject: 'def', repoMapping: 'backend => api' });
    expect(toTaskFields(issue(), settings)).toMatchObject({ projectRefs: ['web', 'def'], mappedProjectRefs: ['web'], fallbackProjectRefs: ['def'], repoRefs: ['api'] });
  });

  it('settings name the product Hive5 and use no em dash', () => {
    const text = linearSettingsFields.map((f) => `${f.label} ${f.help ?? ''} ${f.placeholder ?? ''}`).join('\n');
    expect(text).not.toMatch(/\bHive\b(?!5)/);
    expect(text).not.toContain('\u2014');
  });
});
