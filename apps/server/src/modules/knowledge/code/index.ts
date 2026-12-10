import type { SemanticIndex } from '../semantic/index.ts';
import { createCodeDeps, type CodeCtx, type CodeIndexOptions, type ResolveViewer } from './deps.ts';
import { createCodeEmbedder } from './embed.ts';
import { createCodeOverview, createCodeRepos } from './repos.ts';
import { createCodeScheduler } from './scheduler.ts';
import { createCodeSearch } from './search.ts';
import { createCodeSync, createCodeToggle } from './sync.ts';

export type { CodeIndexOptions } from './deps.ts';
export { codeSnippet, githubUrl } from './search.ts';

export type CodeIndex = ReturnType<typeof createCodeIndex>;

export function createCodeIndex(ctx: CodeCtx, semantic: SemanticIndex | null, resolveViewer: ResolveViewer, opts: CodeIndexOptions = {}) {
  const deps = createCodeDeps(ctx, semantic, opts);
  const repos = createCodeRepos(deps);
  const { wipe, sync } = createCodeSync(deps, repos);
  const scheduler = createCodeScheduler(deps, repos, sync, opts.pollMs ?? 60_000);
  const { requestSync } = scheduler;
  const embedPending = createCodeEmbedder(deps, opts.embedBatch ?? 32);
  const { search, read } = createCodeSearch(deps, repos, resolveViewer);

  if (semantic && deps.config.enabled) semantic.addIndexer(embedPending);

  return {
    config: deps.config,
    overview: createCodeOverview(deps, repos, requestSync),
    setEnabled: createCodeToggle(deps, repos, wipe, requestSync),
    requestSync,
    refreshForGithubRepo: scheduler.refreshForGithubRepo,
    onProjectReposChanged: scheduler.onProjectReposChanged,
    pruneMirrors: scheduler.pruneMirrors,
    ensureRows: repos.ensureRows,
    resolveRepoRef: repos.resolveRepoRef,
    sync,
    drainSync: scheduler.drainSync,
    embedPending,
    search,
    read,
    start: scheduler.start,
    stop: scheduler.stop,
    wake: scheduler.wake,
    repoInfo: repos.repoInfo,
    loadRepo: repos.loadRepo,
    loadRow: repos.loadRow,
  };
}
