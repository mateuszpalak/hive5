import { z } from 'zod';
import type { Actor } from '../identity.ts';
import type { Id, IsoDate } from '../primitives.ts';
import type { ApiTokenInfo } from '../api.ts';
import { MEMORY_CHANGE_KINDS, type KnowledgeDoc, type KnowledgeDocType, type KnowledgeScope, type KnowledgeSearchHit, type MemoryItem, type SearchMode, type SearchRetriever } from '../knowledge.ts';
import type { CodeFileContent, CodeIndexOverview, CodeRepoInfo, CodeSearchHit, CodeSearchResult, SemanticStatus } from '../search.ts';
import { actorSchema } from '../api-responses.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from '../wire-schema.ts';

export type KnowledgeScopeKind = KnowledgeScope['kind'];
export type KnowledgeDocSource = 'hive' | 'marketplace';
export type KnowledgeSemanticFallback = 'server-disabled' | 'org-disabled' | 'not-ready';

export interface KnowledgeDocSummary extends Omit<KnowledgeDoc, 'body'> {
  excerpt: string;
  source: KnowledgeDocSource;
  authorName: string;
}

export interface KnowledgeDocDetail {
  doc: KnowledgeDoc;
  source: KnowledgeDocSource;
  sourceSlug: string | null;
  sourceVersion: string | null;
  authorName: string;
  canEdit: boolean;
  canDelete: boolean;
  links: KnowledgeDocSummary[];
  backlinks: KnowledgeDocSummary[];
}

export interface KnowledgeDocVersion {
  docId: Id;
  version: number;
  type: KnowledgeDocType;
  title: string;
  body: string;
  tags: string[];
  author: Actor;
  authorName: string;
  message: string;
  createdAt: IsoDate;
}

export interface KnowledgeTreeCount {
  scope: KnowledgeScopeKind;
  projectId: Id | null;
  ownerId: Id | null;
  type: KnowledgeDocType;
  count: number;
}

export interface KnowledgeRulesOverview {
  projectId: Id;
  orgGuidelines: (KnowledgeDocSummary & { enabled: boolean })[];
  projectRules: KnowledgeDocSummary[];
  text: string;
  canManage: boolean;
}

export interface KnowledgeMcpInfo {
  url: string;
  serverName: string;
  tools: { name: string; description: string }[];
}

export interface KnowledgeSearchResponse {
  hits: KnowledgeSearchHit[];
  mode: SearchMode;
  fallback: KnowledgeSemanticFallback | null;
}

export interface KnowledgeMemoriesResponse {
  memories: MemoryItem[];
  mode: SearchMode;
  fallback: KnowledgeSemanticFallback | null;
  canShare?: boolean;
}

export interface KnowledgeSemanticInfo {
  status: SemanticStatus;
  canManage: boolean;
}

export interface ApiTokenCreated {
  token: string;
  id: Id;
  expiresAt: IsoDate;
}

const text = z.string();
const nullableId = idSchema.nullable();
const nullableDate = isoDateSchema.nullable();
const tags = z.array(z.string().max(200));
const count = z.number().int().nonnegative();

const docType = tolerantEnum(['note', 'prd', 'adr', 'acceptance_criteria', 'guideline', 'artifact', 'memory'], 'note');
const searchMode = tolerantEnum(['fulltext', 'semantic', 'hybrid'], 'fulltext');
const retriever = tolerantEnum(['fulltext', 'semantic'], 'fulltext');
const fallback = tolerantEnum(['server-disabled', 'org-disabled', 'not-ready'], 'not-ready').nullable();
const docSource = tolerantEnum(['hive', 'marketplace'], 'hive');
const matchedBy = z.array(retriever).optional() satisfies z.ZodType<SearchRetriever[] | undefined>;

const knowledgeScopeSchema = conforms<KnowledgeScope>()(
  z.discriminatedUnion('kind', [
    z.looseObject({ kind: z.literal('org'), orgId: idSchema }),
    z.looseObject({ kind: z.literal('project'), orgId: idSchema, projectId: idSchema }),
    z.looseObject({ kind: z.literal('user'), orgId: idSchema, userId: idSchema }),
    z.looseObject({ kind: z.literal('agent'), orgId: idSchema, agentId: idSchema }),
  ]),
);

const docMetaShape = {
  id: idSchema,
  scope: knowledgeScopeSchema,
  type: docType,
  title: text,
  tags,
  links: z.array(idSchema),
  author: actorSchema,
  version: z.number().int(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
};

export const knowledgeDocSchema = conforms<KnowledgeDoc>()(z.looseObject({ ...docMetaShape, body: text }));

const docSummaryShape = { ...docMetaShape, excerpt: text, source: docSource, authorName: text };

export const knowledgeDocSummarySchema = conforms<KnowledgeDocSummary>()(z.looseObject(docSummaryShape));

export const knowledgeDocResponseSchema = conforms<{ doc: KnowledgeDoc }>()(z.looseObject({ doc: knowledgeDocSchema }));

export const knowledgeDocsResponseSchema = conforms<{ docs: KnowledgeDocSummary[] }>()(z.looseObject({ docs: z.array(knowledgeDocSummarySchema) }));

export const knowledgeDocDetailSchema = conforms<KnowledgeDocDetail>()(
  z.looseObject({
    doc: knowledgeDocSchema,
    source: docSource,
    sourceSlug: z.string().nullable(),
    sourceVersion: z.string().nullable(),
    authorName: text,
    canEdit: z.boolean(),
    canDelete: z.boolean(),
    links: z.array(knowledgeDocSummarySchema),
    backlinks: z.array(knowledgeDocSummarySchema),
  }),
);

const docVersionSchema = conforms<KnowledgeDocVersion>()(
  z.looseObject({
    docId: idSchema,
    version: z.number().int(),
    type: docType,
    title: text,
    body: text,
    tags,
    author: actorSchema,
    authorName: text,
    message: text,
    createdAt: isoDateSchema,
  }),
);

export const knowledgeVersionsResponseSchema = conforms<{ versions: KnowledgeDocVersion[] }>()(z.looseObject({ versions: z.array(docVersionSchema) }));

const treeCountSchema = conforms<KnowledgeTreeCount>()(
  z.looseObject({ scope: tolerantEnum(['org', 'project', 'user', 'agent'], 'org'), projectId: nullableId, ownerId: nullableId, type: docType, count }),
);

export const knowledgeTreeResponseSchema = conforms<{ counts: KnowledgeTreeCount[] }>()(z.looseObject({ counts: z.array(treeCountSchema) }));

export const knowledgeTagsResponseSchema = conforms<{ tags: { tag: string; count: number }[] }>()(z.looseObject({ tags: z.array(z.looseObject({ tag: text, count })) }));

const searchHitSchema = conforms<KnowledgeSearchHit>()(z.looseObject({ doc: knowledgeDocSchema, snippet: text, rank: z.number(), score: z.number().optional(), matchedBy }));

export const knowledgeSearchResponseSchema = conforms<KnowledgeSearchResponse>()(z.looseObject({ hits: z.array(searchHitSchema), mode: searchMode, fallback }));

export const knowledgeMemorySchema = conforms<MemoryItem>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    owner: z.looseObject({ kind: tolerantEnum(['user', 'agent'], 'user'), id: idSchema }),
    content: text,
    tags,
    createdAt: isoDateSchema,
    visibility: tolerantEnum(['owner', 'team', 'pending'], 'owner').optional(),
    projectId: nullableId.optional(),
    sourceRunId: nullableId.optional(),
    pendingFor: nullableId.optional(),
    change: z
      .looseObject({ kind: z.enum(MEMORY_CHANGE_KINDS), memoryId: idSchema })
      .nullable()
      .optional(),
  }),
);

export const knowledgeMemoryResponseSchema = conforms<{ memory: MemoryItem }>()(z.looseObject({ memory: knowledgeMemorySchema }));

export const knowledgeMemoriesResponseSchema = conforms<KnowledgeMemoriesResponse>()(
  z.looseObject({ memories: z.array(knowledgeMemorySchema), mode: searchMode, fallback, canShare: z.boolean().optional() }),
);

export const knowledgeRulesOverviewSchema = conforms<KnowledgeRulesOverview>()(
  z.looseObject({
    projectId: idSchema,
    orgGuidelines: z.array(z.looseObject({ ...docSummaryShape, enabled: z.boolean() })),
    projectRules: z.array(knowledgeDocSummarySchema),
    text,
    canManage: z.boolean(),
  }),
);

export const knowledgeDisabledGuidelinesResponseSchema = conforms<{ disabled: Id[] }>()(z.looseObject({ disabled: z.array(idSchema) }));

export const semanticStatusSchema = conforms<SemanticStatus>()(
  z.looseObject({
    model: text,
    dimensions: z.number(),
    ready: z.boolean(),
    indexed: count,
    total: count,
    pending: count,
    lastError: z.string().nullable(),
    updatedAt: nullableDate,
    available: z.boolean(),
    unavailableReason: text,
    enabled: z.boolean(),
    phase: tolerantEnum(['disabled', 'idle', 'loading', 'ready', 'error'], 'idle'),
    chunks: count,
  }),
);

export const knowledgeSemanticInfoSchema = conforms<KnowledgeSemanticInfo>()(z.looseObject({ status: semanticStatusSchema, canManage: z.boolean() }));

export const knowledgeSemanticStatusResponseSchema = conforms<{ status: SemanticStatus }>()(z.looseObject({ status: semanticStatusSchema }));

export const codeRepoInfoSchema = conforms<CodeRepoInfo>()(
  z.looseObject({
    repoId: idSchema.optional(),
    repoName: text.optional(),
    repoSlug: text.optional(),
    primary: z.boolean().optional(),
    projectId: idSchema,
    projectName: text,
    source: z.string().nullable(),
    branch: z.string().nullable(),
    enabled: z.boolean(),
    status: tolerantEnum(['off', 'no-repo', 'queued', 'syncing', 'ready', 'error'], 'error'),
    indexedCommit: z.string().nullable(),
    files: count,
    bytes: count,
    chunks: count,
    embedded: count,
    skipped: z.record(z.string(), z.number()),
    truncated: z.boolean(),
    lastError: z.string().nullable(),
    lastSyncedAt: nullableDate,
  }),
);

export const codeRepoResponseSchema = conforms<{ repo: CodeRepoInfo }>()(z.looseObject({ repo: codeRepoInfoSchema }));

export const codeIndexOverviewSchema = conforms<CodeIndexOverview>()(
  z.looseObject({
    available: z.boolean(),
    unavailableReason: text,
    semantic: z.boolean(),
    intervalMinutes: z.number(),
    limits: z.looseObject({ maxFileKb: z.number(), maxFiles: z.number(), maxTotalMb: z.number() }),
    canManage: z.boolean(),
    repos: z.array(codeRepoInfoSchema),
    projects: z.array(z.looseObject({ id: idSchema, name: text })).optional(),
  }),
);

const codeSearchHitSchema = conforms<CodeSearchHit>()(
  z.looseObject({
    id: text,
    projectId: idSchema,
    projectName: text,
    repoId: idSchema.optional(),
    repoName: text.optional(),
    repoSlug: text.optional(),
    path: text,
    language: text,
    startLine: z.number().int(),
    endLine: z.number().int(),
    symbol: z.string().nullable(),
    snippet: text,
    snippetStartLine: z.number().int(),
    commit: z.string().nullable(),
    url: z.string().nullable(),
    rank: z.number(),
    score: z.number().optional(),
    matchedBy,
  }),
);

export const codeSearchResultSchema = conforms<CodeSearchResult>()(z.looseObject({ hits: z.array(codeSearchHitSchema), mode: searchMode, fallback }));

const codeFileContentSchema = conforms<CodeFileContent>()(
  z.looseObject({
    projectId: idSchema,
    repoId: idSchema.optional(),
    path: text,
    language: text,
    commit: text,
    startLine: z.number().int(),
    endLine: z.number().int(),
    totalLines: z.number().int(),
    content: text,
    url: z.string().nullable(),
  }),
);

export const codeFileResponseSchema = conforms<{ file: CodeFileContent }>()(z.looseObject({ file: codeFileContentSchema }));

export const knowledgeMcpInfoSchema = conforms<KnowledgeMcpInfo>()(z.looseObject({ url: text, serverName: text, tools: z.array(z.looseObject({ name: text, description: text })) }));

const apiTokenInfoSchema = conforms<ApiTokenInfo>()(z.looseObject({ id: idSchema, name: text, createdAt: isoDateSchema, lastUsedAt: nullableDate, expiresAt: isoDateSchema }));

export const apiTokensResponseSchema = conforms<{ tokens: ApiTokenInfo[] }>()(z.looseObject({ tokens: z.array(apiTokenInfoSchema) }));

export const apiTokenCreatedSchema = conforms<ApiTokenCreated>()(z.looseObject({ token: text, id: idSchema, expiresAt: isoDateSchema }));
