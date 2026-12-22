import { useState } from 'react';
import { useSession } from './session';

export type ProjectScope = 'current' | 'all' | 'none';

export interface ProjectScopeState {
  scope: ProjectScope;
  setScope(scope: ProjectScope): void;
  query: string | undefined;
  matches(projectId: string | null | undefined, opts?: { withUnscoped?: boolean }): boolean;
}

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

export function useProjectScope(): ProjectScopeState {
  const { project } = useSession();
  const currentId = project?.id ?? null;
  const [choice, setChoice] = useState<{ projectId: string | null; scope: ProjectScope } | null>(null);
  const scope: ProjectScope = choice && choice.projectId === currentId ? choice.scope : currentId ? 'current' : 'all';
  return projectScopeState(currentId, scope, (next) => setChoice({ projectId: currentId, scope: next }));
}
