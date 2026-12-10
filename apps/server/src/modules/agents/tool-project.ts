import type { Id } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import * as repo from './repo.ts';

export interface RunProjectRef {
  id: Id;
  name: string;
}

export function runProjectLoader(ctx: ModuleContext, runId: Id, orgId: Id): () => Promise<RunProjectRef | null> {
  let pending: Promise<RunProjectRef | null> | null = null;
  const load = async (): Promise<RunProjectRef | null> => {
    const run = await repo.getRun(ctx.db, runId);
    if (!run?.projectId) return null;
    const project = await ctx.identity.getProject(run.projectId).catch(() => null);
    if (!project) return { id: run.projectId, name: run.projectId };
    return project.orgId === orgId ? { id: project.id, name: project.name } : null;
  };
  return () => (pending ??= load());
}

export function taskOutsideProject(project: RunProjectRef): string {
  return `This run works in the project "${project.name}": it can read and change only tasks of that project. Ask a person to do this in the other project, or start a run there.`;
}

export function createOutsideProject(project: RunProjectRef): string {
  return `This run works in the project "${project.name}": it can create tasks only in that project. Leave out projectId, or ask a person to start a run in the other project.`;
}

export function channelOutsideProject(project: RunProjectRef): string {
  return `This run works in the project "${project.name}": it can write only in the conversation the request comes from, in channels of that project and in channels without a project.`;
}

export function channelInProject(channelProjectId: Id | null | undefined, project: RunProjectRef): boolean {
  return !channelProjectId || channelProjectId === project.id;
}
