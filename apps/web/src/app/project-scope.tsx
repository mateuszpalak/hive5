import { useState } from 'react';
import { defineMessages } from '@/lib/i18n';
import { Select } from '@/ui';
import { useSession } from './session';

const messages = defineMessages(
  'projectScope',
  {
    label: 'Project filter',
    current: 'Project: {name}',
    all: 'All projects',
    none: 'No project',
  },
  {
    label: 'Filtr projektu',
    current: 'Projekt: {name}',
    all: 'Wszystkie projekty',
    none: 'Bez projektu',
  },
);

/**
 * PLQ-609 (PLQ-604 e2): which projects a list shows. `current` = the project chosen in the top
 * bar, `all` = every project, `none` = only what has no project. The top bar stays the only
 * project context (D36): a list can widen to all projects or narrow to "No project", but it never
 * picks another project on its own.
 */
export type ProjectScope = 'current' | 'all' | 'none';

export interface ProjectScopeState {
  scope: ProjectScope;
  setScope(scope: ProjectScope): void;
  /** the API query value: the current project's id, `none`, or undefined for all projects */
  query: string | undefined;
  /**
   * whether an item of `projectId` is in scope. `withUnscoped`: in the current project an item
   * without a project is shown too (definitions such as workflows and automations without a
   * project apply to every project); runs never use it.
   */
  matches(projectId: string | null | undefined, opts?: { withUnscoped?: boolean }): boolean;
}

/** Pure part of {@link useProjectScope} (tests). */
export function projectScopeState(currentProjectId: string | null, scope: ProjectScope, setScope: (scope: ProjectScope) => void = () => {}): ProjectScopeState {
  const effective: ProjectScope = scope === 'current' && !currentProjectId ? 'all' : scope;
  return {
    scope: effective,
    setScope,
    query: effective === 'none' ? 'none' : effective === 'current' ? (currentProjectId ?? undefined) : undefined,
    matches(projectId, opts) {
      if (effective === 'all') return true;
      if (effective === 'none') return !projectId;
      return projectId === currentProjectId || (!!opts?.withUnscoped && !projectId);
    },
  };
}

/**
 * A list's project scope. It follows the top bar: it starts at the current project (or all
 * projects when none is chosen) and starts over when the top bar project changes.
 */
export function useProjectScope(): ProjectScopeState {
  const { project } = useSession();
  const currentId = project?.id ?? null;
  const [choice, setChoice] = useState<{ projectId: string | null; scope: ProjectScope } | null>(null);
  const scope: ProjectScope = choice && choice.projectId === currentId ? choice.scope : currentId ? 'current' : 'all';
  return projectScopeState(currentId, scope, (next) => setChoice({ projectId: currentId, scope: next }));
}

/** The list's project scope select: "Project: <current>", "All projects", "No project". */
export function ProjectScopeSelect({ state, className }: { state: ProjectScopeState; className?: string }) {
  const { project } = useSession();
  return (
    <Select aria-label={messages.t('label')} controlSize="sm" className={className ?? 'w-auto'} value={state.scope} onChange={(e) => state.setScope(e.target.value as ProjectScope)}>
      {project && <option value="current">{messages.t('current', { name: project.name })}</option>}
      <option value="all">{messages.t('all')}</option>
      <option value="none">{messages.t('none')}</option>
    </Select>
  );
}
