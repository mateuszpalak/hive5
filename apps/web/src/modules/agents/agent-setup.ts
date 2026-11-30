import { AGENT_SETUP_STEPS, type AgentSetupState, type AgentSetupStep, type Id, type UserSettings } from '@hive/contracts';
import type { AgentDetails, PickerOption } from './types';
import { formMessages } from './form.messages';

const { t: tr } = formMessages;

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

function notInstalled(selected: string[], options: PickerOption[] | undefined): number {
  if (!options) return 0;
  return selected.filter((slug) => !options.some((o) => o.slug === slug && o.installed)).length;
}

export function setupSteps(agent: SetupAgent, state: AgentSetupState | null, installed?: SetupInstalled, projectName?: string | null): SetupStepView[] {
  const acked = new Set(state?.done ?? []);
  const instructions = agent.instructions.trim().length > 0;
  const missingSkills = notInstalled(agent.skills, installed?.skills);
  const missingApps = notInstalled(agent.apps, installed?.apps);
  const project = agent.knowledgeScope.kind === 'project';
  const steps: Record<AgentSetupStep, Omit<SetupStepView, 'id'>> = {
    instructions: {
      label: tr('setup.instructions'),
      hint: instructions ? tr('setup.instructionsReady') : tr('setup.instructionsHint'),
      action: instructions ? tr('setup.improve') : tr('setup.write'),
      done: instructions || acked.has('instructions'),
    },
    skills: {
      label: tr('setup.skills'),
      hint: agent.skills.length === 0 ? tr('setup.skillsHint') : missingSkills > 0 ? tr('setup.skillsMissing', { count: missingSkills }) : tr('setup.skillsCount', { count: agent.skills.length }),
      action: agent.skills.length ? tr('setup.change') : tr('setup.add'),
      done: (agent.skills.length > 0 && missingSkills === 0) || acked.has('skills'),
    },
    apps: {
      label: tr('setup.apps'),
      hint: agent.apps.length === 0 ? tr('setup.appsHint') : missingApps > 0 ? tr('setup.appsMissing', { count: missingApps }) : agent.apps.join(', '),
      action: agent.apps.length ? tr('setup.change') : tr('setup.connect'),
      done: (agent.apps.length > 0 && missingApps === 0) || acked.has('apps'),
    },
    permissions: {
      label: tr('setup.permissions'),
      hint: tr('setup.permissionsNow', { permission: tr(`setup.permission.${agent.permissions}`) }),
      action: tr('setup.set'),
      done: acked.has('permissions'),
    },
    project: {
      label: tr('setup.project'),
      hint: project ? (projectName ? tr('setup.inProject', { name: projectName }) : tr('setup.inSomeProject')) : tr('setup.projectHint'),
      action: project ? tr('setup.change') : tr('setup.choose'),
      done: project || acked.has('project'),
    },
    'first-task': {
      label: tr('setup.firstTask'),
      hint: agent.lastRunAt ? tr('setup.alreadyWorked') : tr('setup.firstTaskHint'),
      action: tr('setup.delegate'),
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
