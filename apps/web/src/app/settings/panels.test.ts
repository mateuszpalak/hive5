import { afterEach, describe, expect, it } from 'vitest';
import type { OrgRole } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';
import { settingsSections } from '../modules';
import { sectionComponent } from './core-sections';
import { findSettingsPlace, GROUP_ORDER, SETTINGS_PANELS, settingsPanelInfos } from './panels';

const RANK: Readonly<Record<OrgRole, number>> = { member: 0, admin: 1, owner: 2 };
const panelsOf = (role: OrgRole, off: ReadonlySet<string> = new Set()) => settingsPanelInfos((needed) => RANK[role] >= RANK[needed], off);
const sectionsOf = (role: OrgRole, off?: ReadonlySet<string>) => Object.fromEntries(panelsOf(role, off).map((p) => [p.id, p.sections.map((s) => s.id)]));

const EVERYTHING = {
  profile: ['profile'],
  appearance: ['appearance'],
  notifications: ['notifications'],
  'ai-accounts': ['ai-accounts'],
  tokens: ['tokens'],
  'agent-work': ['agents-run-end', 'automations-pr-fixes', 'agents-worktrees'],
  'agent-safety': ['agents-autonomy', 'agents-permission-rules', 'agents-stop-rules'],
  'agents-network': ['agents-network'],
  'workflows-gate-rules': ['workflows-gate-rules'],
  org: ['org'],
  team: ['team'],
  projects: ['projects'],
  devices: ['devices'],
  integrations: ['automations-integrations', 'a2a', 'tailscale'],
  'knowledge-search': ['knowledge-search'],
  app: ['app'],
  features: ['experimental', 'modules'],
};

const TAB_BEFORE_948: Readonly<Record<string, string>> = {
  ...Object.fromEntries(Object.entries(EVERYTHING).flatMap(([panel, sections]) => sections.map((s) => [s, panel]))),
  'agents-chain-brake': 'agent-safety',
};

describe('settings panels (PLQ-948, D212)', () => {
  afterEach(() => setLocalePreference('pl'));

  it('has 17 panels in five groups, each with its sections in order, for an admin and an owner', () => {
    expect(SETTINGS_PANELS).toHaveLength(17);
    expect(sectionsOf('admin')).toEqual(EVERYTHING);
    expect(sectionsOf('owner')).toEqual(EVERYTHING);
    expect([...new Set(panelsOf('owner').map((p) => p.group))]).toEqual(GROUP_ORDER);
  });

  it('a member keeps every section that never asked for a role, and loses only the others', () => {
    const { 'agents-network': _network, 'workflows-gate-rules': _gates, ...rest } = EVERYTHING;
    expect(sectionsOf('member')).toEqual({
      ...rest,
      'agent-safety': ['agents-permission-rules', 'agents-stop-rules'],
      integrations: ['a2a'],
      features: ['experimental'],
    });
  });

  it('a module that is off takes only its sections; a panel left empty goes away', () => {
    const left = sectionsOf('admin', new Set(['a2a', 'workflows', 'automations']));
    expect(left['integrations']).toEqual(['tailscale']);
    expect(left['agent-work']).toEqual(['agents-run-end', 'agents-worktrees']);
    expect(left).not.toHaveProperty('workflows-gate-rules');
    expect(sectionsOf('member', new Set(['a2a']))).not.toHaveProperty('integrations');
  });

  it('every tab id from before opens the panel its section moved to', () => {
    const panels = panelsOf('owner');
    for (const [tab, panel] of Object.entries(TAB_BEFORE_948)) {
      const place = findSettingsPlace(panels, tab);
      expect([tab, place.panel?.id]).toEqual([tab, panel]);
      if (place.panel!.sections.length > 1) expect(place.section?.id).toBe(tab === 'agents-chain-brake' ? 'agents-autonomy' : tab);
    }
    expect(findSettingsPlace(panels, 'nope').panel).toBeNull();
  });

  it('says whom a panel changes only when all its sections agree', () => {
    const scope = Object.fromEntries(panelsOf('admin').map((p) => [p.id, p.scope]));
    expect(scope).toMatchObject({ 'agent-work': null, 'agent-safety': null, features: null, integrations: 'org', profile: 'personal' });
  });

  it('every section names itself in both languages, has a component and a panel that exists', () => {
    const known = new Set(SETTINGS_PANELS.map((p) => p.id));
    for (const locale of ['en', 'pl'] as const) {
      setLocalePreference(locale);
      for (const panel of panelsOf('owner')) {
        expect(panel.label).toBeTruthy();
        expect(panel.hint).toBeTruthy();
        for (const s of panel.sections) {
          expect(s.label).toBeTruthy();
          expect(s.hint).toBeTruthy();
          expect(sectionComponent(s)).toBeTruthy();
        }
      }
    }
    expect(settingsSections.every((s) => known.has(s.panel))).toBe(true);
  });
});
