import { AGENT_SETUP_STEPS, type AgentSetupState, type AgentSetupStep, type Id, type UserSettings } from '@hive/contracts';
import type { AgentDetails, PickerOption } from './types';

/**
 * U6 — a new agent is created in two short steps; everything else waits in a checklist pinned at the
 * top of its DM (and on its page). Each step ticks itself from the agent's real settings; the ones a
 * default can satisfy (permissions, where it works) tick once the person saved them in the editor.
 */

export interface SetupStepView {
  id: AgentSetupStep;
  label: string;
  /** one line under the label: what is set, or why it is worth doing */
  hint: string;
  /** the action button */
  action: string;
  done: boolean;
}

export interface SetupInstalled {
  skills: PickerOption[];
  apps: PickerOption[];
}

type SetupAgent = Pick<AgentDetails, 'name' | 'instructions' | 'skills' | 'apps' | 'permissions' | 'knowledgeScope' | 'lastRunAt'>;

const PERMISSION_LABEL: Record<AgentDetails['permissions'], string> = { read_only: 'Tylko odczyt', ask_first: 'Pyta przed zmianami', full: 'Pełny dostęp' };

function notInstalled(selected: string[], options: PickerOption[] | undefined): number {
  if (!options) return 0;
  return selected.filter((slug) => !options.some((o) => o.slug === slug && o.installed)).length;
}

const plural = (n: number, one: string, few: string, many: string) => `${n} ${n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many}`;

export function setupSteps(agent: SetupAgent, state: AgentSetupState | null, installed?: SetupInstalled, projectName?: string | null): SetupStepView[] {
  const acked = new Set(state?.done ?? []);
  const instructions = agent.instructions.trim().length > 0;
  const missingSkills = notInstalled(agent.skills, installed?.skills);
  const missingApps = notInstalled(agent.apps, installed?.apps);
  const project = agent.knowledgeScope.kind === 'project';
  const steps: Record<AgentSetupStep, Omit<SetupStepView, 'id'>> = {
    instructions: {
      label: 'Instrukcje',
      hint: instructions ? 'Są gotowe, możesz je doprecyzować.' : 'Jak ma pracować i czego unikać.',
      action: instructions ? 'Popraw' : 'Napisz',
      done: instructions || acked.has('instructions'),
    },
    skills: {
      label: 'Skille',
      hint:
        agent.skills.length === 0
          ? 'Wiedza specjalistyczna, np. checklista recenzji.'
          : missingSkills > 0
            ? `${plural(missingSkills, 'skill czeka', 'skille czekają', 'skilli czeka')} na instalację w Marketplace.`
            : plural(agent.skills.length, 'skill', 'skille', 'skilli'),
      action: agent.skills.length ? 'Zmień' : 'Dodaj',
      done: (agent.skills.length > 0 && missingSkills === 0) || acked.has('skills'),
    },
    apps: {
      label: 'Aplikacje',
      hint:
        agent.apps.length === 0
          ? 'GitHub, Linear, Sentry i inne narzędzia.'
          : missingApps > 0
            ? `${plural(missingApps, 'aplikacja czeka', 'aplikacje czekają', 'aplikacji czeka')} na instalację w Marketplace.`
            : agent.apps.join(', '),
      action: agent.apps.length ? 'Zmień' : 'Podłącz',
      done: (agent.apps.length > 0 && missingApps === 0) || acked.has('apps'),
    },
    permissions: {
      label: 'Uprawnienia narzędzi',
      hint: `Teraz: ${PERMISSION_LABEL[agent.permissions].toLowerCase()}.`,
      action: 'Ustaw',
      done: acked.has('permissions'),
    },
    project: {
      label: 'Projekt i repozytorium',
      hint: project ? `Pracuje w projekcie${projectName ? ` ${projectName}` : ''}.` : 'Żeby znał kod i wiedzę projektu.',
      action: project ? 'Zmień' : 'Wybierz',
      done: project || acked.has('project'),
    },
    'first-task': {
      label: 'Pierwsze zadanie',
      hint: agent.lastRunAt ? 'Agent już pracował.' : 'Napisz, co ma zrobić na start.',
      action: 'Zleć',
      done: agent.lastRunAt !== null || acked.has('first-task'),
    },
  };
  return AGENT_SETUP_STEPS.map((id) => ({ id, ...steps[id] }));
}

export function setupProgress(steps: SetupStepView[]): { done: number; total: number; complete: boolean } {
  const done = steps.filter((s) => s.done).length;
  return { done, total: steps.length, complete: done === steps.length };
}

export function agentSetupOf(settings: UserSettings, agentId: Id): AgentSetupState | null {
  return settings.agentSetup?.[agentId] ?? null;
}

/** The settings patch for one agent's checklist (UserSettings merge `agentSetup` as a whole). */
export function agentSetupPatch(settings: UserSettings, agentId: Id, patch: Partial<AgentSetupState>): { agentSetup: Record<Id, AgentSetupState> } {
  const all = settings.agentSetup ?? {};
  const current = all[agentId] ?? { createdAt: new Date().toISOString() };
  return { agentSetup: { ...all, [agentId]: { ...current, ...patch } } };
}

/** Mark a step as saved in its editor. */
export function ackStep(state: AgentSetupState | null, step: AgentSetupStep): AgentSetupStep[] {
  const done = new Set(state?.done ?? []);
  done.add(step);
  return AGENT_SETUP_STEPS.filter((s) => done.has(s));
}

/** New checklists for freshly created agents. */
export function startSetups(settings: UserSettings, agentIds: Id[], now = new Date()): { agentSetup: Record<Id, AgentSetupState> } {
  const all = { ...(settings.agentSetup ?? {}) };
  for (const id of agentIds) all[id] = { createdAt: now.toISOString() };
  return { agentSetup: all };
}
