import type { Actor, CodeRepoStatus, Id, IsoDate, ProjectRepo } from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import type { Viewer } from '../access.ts';
import type { SemanticIndex } from '../semantic/index.ts';
import { CODE_CHUNKER_VERSION } from './chunker.ts';
import { codeIndexConfig, type CodeIndexConfig } from './config.ts';
import { CodeMirror, repoSourceOf, validBranch, type RepoSource } from './git.ts';

export interface CodeIndexOptions {
  config?: CodeIndexConfig;
  embedBatch?: number;
  pollMs?: number;
}

export type ResolveViewer = (actor: Actor, orgId: Id, actingUserId?: Id) => Promise<Viewer>;

export type CodeCtx = Pick<ModuleContext, 'db' | 'bus' | 'log' | 'config' | 'services' | 'identity'>;

export interface RepoRow {
  repoId: Id;
  projectId: Id;
  orgId: Id;
  enabled: boolean;
  source: string;
  branch: string | null;
  status: Exclude<CodeRepoStatus, 'off'>;
  indexedCommit: string | null;
  files: number;
  bytes: number;
  skipped: Record<string, number>;
  truncated: boolean;
  lastError: string | null;
  lastSyncedAt: IsoDate | null;
}

export type IndexedRepo = ProjectRepo & { projectName: string };

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function resolve(repo: Pick<ProjectRepo, 'sourceKind' | 'source' | 'defaultBranch'>): { src: RepoSource | null; branch: string | null } {
  return { src: repoSourceOf(repo), branch: validBranch(repo.defaultBranch) };
}

export type CodeDeps = ReturnType<typeof createCodeDeps>;

export function createCodeDeps(ctx: CodeCtx, semantic: SemanticIndex | null, opts: CodeIndexOptions) {
  const { db } = ctx;
  return {
    ctx,
    db,
    log: ctx.log,
    semantic,
    config: opts.config ?? codeIndexConfig(ctx.config.moduleEnv),
    mirror: new CodeMirror(ctx.config.dataDir),
    indexKey: semantic?.indexKey ?? '',
    sourceVersion: `#c${CODE_CHUNKER_VERSION}`,
    moduleOn: () => db`NOT EXISTS (SELECT 1 FROM org_modules om WHERE om.org_id = k.org_id AND om.module_id = 'knowledge' AND NOT om.enabled)`,
    state: { started: false, stopped: false, current: null as Id | null },
  };
}
