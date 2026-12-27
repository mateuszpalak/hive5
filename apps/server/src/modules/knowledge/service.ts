import type { KnowledgeContext } from './settings.ts';
import { canAccessMemories } from './access.ts';
import { createCodeIndex } from './code/index.ts';
import type { SemanticIndex } from './semantic/index.ts';
import { createDocBrowse } from './service/browse.ts';
import { createKnowledgeDeps } from './service/deps.ts';
import { createDocEdits, createDocWriter } from './service/docs.ts';
import { createMemoryRecall, createMemoryStore } from './service/memories.ts';
import { createRules } from './service/rules.ts';
import { createDocSearch } from './service/search.ts';
import type { KnowledgeServiceImpl } from './types.ts';

export type { DocDetail, ListDocsInput } from './service/browse.ts';
export { docAudience } from './service/deps.ts';
export { MAX_BODY, MAX_TITLE } from './service/docs.ts';
export { MAX_MEMORY, rankByProject, type RecallResult } from './service/memories.ts';
export type { RulesOverview } from './service/rules.ts';
export type { SearchResult } from './service/search.ts';

export type Knowledge = ReturnType<typeof createKnowledgeService>;

export function createKnowledgeService(ctx: KnowledgeContext, semantic: SemanticIndex | null = null) {
  const deps = createKnowledgeDeps(ctx, semantic);
  const docSearch = createDocSearch(deps);
  const writer = createDocWriter(deps);
  const edits = createDocEdits(deps, writer);
  const browse = createDocBrowse(deps);
  const recall = createMemoryRecall(deps);
  const memories = createMemoryStore(deps);
  const rules = createRules(deps);
  const code = createCodeIndex(ctx, semantic, deps.resolveViewer);

  const service = {
    resolveViewer: deps.resolveViewer,
    syncGuidelines: rules.syncGuidelines,
    search: docSearch.search,
    searchDetailed: docSearch.searchDetailed,
    write: writer.write,
    get: browse.get,
    readDoc: browse.readDoc,
    deleteDoc: edits.deleteDoc,
    remember: memories.remember,
    suggestMemory: memories.suggest,
    recall: recall.recall,
    recallDetailed: recall.recallDetailed,
    forget: memories.forget,
    getMemory: memories.getMemory,
    updateMemory: memories.updateMemory,
    resolvePendingMemory: memories.resolvePendingMemory,
    canAccessMemories,
    guidelinesFor: rules.guidelinesFor,
    rulesOverview: rules.rulesOverview,
    setDisabledGuidelines: rules.setDisabledGuidelines,
    listDocs: browse.listDocs,
    docDetail: browse.docDetail,
    versions: browse.versions,
    restoreVersion: edits.restoreVersion,
    tags: browse.tags,
    treeCounts: browse.treeCounts,
    code,
    searchCode: code.search,
    readCode: code.read,
  };

  return service satisfies KnowledgeServiceImpl;
}
