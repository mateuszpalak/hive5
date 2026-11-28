import { describe, expect, it } from 'vitest';
import { ackStep, agentSetupPatch, setupProgress, setupSteps, startSetups } from './agent-setup';
import { availableTeams, closeNewAgent, openNewAgent, teamTemplate, TEAM_TEMPLATES } from './team-templates';
import { stashFullFormDraft, takeFullFormDraft, validateNewAgentSearch } from './new-agent';
import { defaultValues } from './AgentForm';

/** U6 — the new agent's setup checklist ticks itself from the agent's real settings. */

const agent = (over: Partial<Parameters<typeof setupSteps>[0]> = {}) => ({
  name: 'Ula',
  instructions: '',
  skills: [] as string[],
  apps: [] as string[],
  permissions: 'ask_first' as const,
  knowledgeScope: { kind: 'org' } as const,
  lastRunAt: null,
  ...over,
});

const opt = (slug: string, installed = true) => ({ slug, name: slug, description: '', icon: null, installed, version: installed ? '1.0.0' : null });

describe('setup checklist', () => {
  it('a blank agent starts with nothing done, in a fixed order', () => {
    const steps = setupSteps(agent(), { createdAt: '2026-11-28T10:00:00Z' });
    expect(steps.map((s) => s.id)).toEqual(['instructions', 'skills', 'apps', 'permissions', 'project', 'first-task']);
    expect(steps.every((s) => !s.done)).toBe(true);
    expect(setupProgress(steps)).toEqual({ done: 0, total: 6, complete: false });
  });

  it('ticks from the agent: instructions, installed skills and apps, a project, a first run', () => {
    const steps = setupSteps(
      agent({ instructions: '# Jak pracujesz', skills: ['review'], apps: ['github'], knowledgeScope: { kind: 'project', projectId: 'p1' }, lastRunAt: '2026-11-28T11:00:00Z' }),
      { createdAt: 'x' },
      { skills: [opt('review')], apps: [opt('github')] },
      'Hive5',
    );
    expect(steps.filter((s) => s.done).map((s) => s.id)).toEqual(['instructions', 'skills', 'apps', 'project', 'first-task']);
    expect(steps.find((s) => s.id === 'project')?.hint).toBe('Pracuje w projekcie Hive5.');
  });

  it('a template skill that is not installed yet keeps the step open and says so', () => {
    const [, skills, apps] = setupSteps(agent({ skills: ['review', 'security'], apps: ['github'] }), { createdAt: 'x' }, { skills: [opt('review'), opt('security', false)], apps: [] });
    expect(skills).toMatchObject({ done: false, hint: '1 skill czeka na instalację w Marketplace.' });
    expect(apps).toMatchObject({ done: false, hint: '1 aplikacja czeka na instalację w Marketplace.' });
  });

  it('permissions tick only once saved in the editor (the default is a choice too)', () => {
    const state = { createdAt: 'x', done: ackStep(null, 'permissions') };
    expect(setupSteps(agent(), state).find((s) => s.id === 'permissions')?.done).toBe(true);
    expect(ackStep(state, 'project')).toEqual(['permissions', 'project']);
    expect(ackStep(state, 'permissions')).toEqual(['permissions']);
  });

  it('settings patches keep the other agents and the step state', () => {
    const settings = { agentSetup: { a1: { createdAt: 'x', done: ['permissions' as const] } } };
    expect(agentSetupPatch(settings, 'a1', { collapsed: true })).toEqual({ agentSetup: { a1: { createdAt: 'x', done: ['permissions'], collapsed: true } } });
    const started = startSetups(settings, ['a2', 'a3'], new Date('2026-11-28T12:00:00Z'));
    expect(Object.keys(started.agentSetup)).toEqual(['a1', 'a2', 'a3']);
    expect(started.agentSetup['a2']).toEqual({ createdAt: '2026-11-28T12:00:00.000Z' });
  });
});

describe('team templates and the dialog request', () => {
  it('offers a team only when every member is in the catalog', () => {
    const product = teamTemplate('product')!;
    expect(product.agents).toEqual(['product-discovery', 'tech-planner', 'implementer', 'qa-tester', 'code-reviewer']);
    expect(availableTeams(product.agents).map((t) => t.id)).toEqual(['product']);
    expect(availableTeams(TEAM_TEMPLATES.flatMap((t) => t.agents)).length).toBe(TEAM_TEMPLATES.length);
    expect(teamTemplate('nope')).toBeNull();
  });

  it('one store opens the dialog from any entry point', () => {
    openNewAgent({ team: 'product' });
    closeNewAgent();
    // no throw, idempotent close
    closeNewAgent();
  });

  it('„Wszystkie ustawienia” hands the typed values to the full form once, for the same template', () => {
    const v = { ...defaultValues(), name: 'Mój' };
    stashFullFormDraft('code-reviewer', v);
    expect(takeFullFormDraft('qa-tester')).toBeNull();
    stashFullFormDraft('code-reviewer', v);
    expect(takeFullFormDraft('code-reviewer')).toEqual(v);
    expect(takeFullFormDraft('code-reviewer')).toBeNull();
    expect(validateNewAgentSearch({ start: 'blank', full: '1' })).toEqual({ start: 'blank', full: true });
    expect(validateNewAgentSearch({ template: 'qa-tester', full: true })).toEqual({ start: 'template', template: 'qa-tester', full: true });
  });
});
