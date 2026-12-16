import type { Audience, Id, KnowledgeService, MemoryItem, MemoryVisibility, PendingMemoryChoice, SearchMode } from '@hive/contracts';
import type { Db } from '../../../sdk.ts';
import { badRequest, sm } from '../../../sdk.ts';
import type { SemanticUnavailable } from '../semantic/index.ts';
import { fuseRrf } from '../semantic/rrf.ts';
import { normalizeTags, prefixTsQuery } from '../text.ts';
import { UUID_RE, clampLimit, type KnowledgeDeps } from './deps.ts';

export const MAX_MEMORY = 20_000;

const MEMORY_COLS = 'id, org_id, owner_kind, owner_id, content, tags, created_at, visibility, project_id, source_run_id, pending_user_id';

type MemoryRow = {
  id: Id;
  orgId: Id;
  ownerKind: 'user' | 'agent';
  ownerId: Id;
  content: string;
  tags: string[];
  createdAt: string;
  visibility: MemoryVisibility;
  projectId: Id | null;
  sourceRunId: Id | null;
  pendingUserId: Id | null;
};

export interface RecallResult {
  memories: MemoryItem[];
  mode: SearchMode;
  fallback: SemanticUnavailable | null;
}

type RememberInput = Parameters<KnowledgeService['remember']>[0];
type RecallInput = Parameters<KnowledgeService['recall']>[0] & { minScore?: number };
type MemoryOwner = RememberInput['owner'];

function toMemory(r: MemoryRow): MemoryItem {
  return {
    id: r.id,
    orgId: r.orgId,
    owner: { kind: r.ownerKind, id: r.ownerId },
    content: r.content,
    tags: r.tags,
    createdAt: r.createdAt,
    visibility: r.visibility,
    projectId: r.projectId,
    sourceRunId: r.sourceRunId,
    pendingFor: r.pendingUserId,
  };
}

export function rankByProject<T extends { projectId?: Id | null }>(items: T[], projectId: Id | undefined): T[] {
  if (!projectId) return items;
  const tier = (m: T) => (m.projectId === projectId ? 0 : m.projectId ? 2 : 1);
  return items
    .map((m, i) => ({ m, i }))
    .sort((a, b) => tier(a.m) - tier(b.m) || a.i - b.i)
    .map((x) => x.m);
}

function memoryAudience(m: MemoryItem): Audience {
  return m.owner.kind === 'user' ? { users: [m.owner.id] } : { org: m.orgId };
}

function semanticMemories(db: Db, input: RecallInput, pendingFor: Id | null, vector: string, floor: number, pool: number): Promise<MemoryRow[]> {
  return db.begin(async (tx) => {
    await tx`SELECT set_config('hnsw.ef_search', '200', true), set_config('hnsw.iterative_scan', 'relaxed_order', true)`;
    return tx<MemoryRow[]>`
      WITH c AS MATERIALIZED (
        SELECT ch.memory_id, ch.embedding <=> ${vector}::vector AS dist
        FROM knowledge_chunks ch JOIN knowledge_memories m ON m.id = ch.memory_id
        WHERE ch.org_id = ${input.orgId} AND ch.memory_id IS NOT NULL
          AND m.org_id = ${input.orgId} AND m.owner_kind = ${input.owner.kind} AND m.owner_id = ${input.owner.id}
          ${
            input.sharedOnly
              ? tx`AND (m.visibility = 'team' OR (m.visibility = 'pending' AND m.pending_user_id = ${pendingFor}))`
              : tx`AND (m.visibility <> 'pending' OR m.pending_user_id = ${pendingFor})`
          }
        ORDER BY ch.embedding <=> ${vector}::vector
        LIMIT ${pool * 2}
      ), best AS (
        SELECT c.memory_id, min(c.dist) AS dist FROM c GROUP BY c.memory_id
      )
      SELECT ${tx.unsafe(
        MEMORY_COLS.split(', ')
          .map((c) => `m.${c}`)
          .join(', '),
      )}
      FROM best JOIN knowledge_memories m ON m.id = best.memory_id
      WHERE 1 - best.dist >= ${floor}
      ORDER BY best.dist, m.created_at DESC
      LIMIT ${pool}`;
  });
}

export function createMemoryRecall(deps: Pick<KnowledgeDeps, 'db' | 'requestedMode' | 'retrievalPlan'>) {
  const { db, requestedMode, retrievalPlan } = deps;

  async function recallDetailed(input: RecallInput): Promise<RecallResult> {
    const pendingFor = input.pendingFor && UUID_RE.test(input.pendingFor) ? input.pendingFor : null;
    const projectId = input.projectId && UUID_RE.test(input.projectId) ? input.projectId : undefined;
    const shared = input.sharedOnly
      ? db`AND (m.visibility = 'team' OR (m.visibility = 'pending' AND m.pending_user_id = ${pendingFor}))`
      : db`AND (m.visibility <> 'pending' OR m.pending_user_id = ${pendingFor})`;
    const projectTier = projectId ? db`CASE WHEN m.project_id = ${projectId} THEN 0 WHEN m.project_id IS NULL THEN 1 ELSE 2 END,` : db``;
    const requested = await requestedMode(input.orgId, input.mode);
    if (!UUID_RE.test(input.owner.id)) return { memories: [], mode: requested, fallback: null };
    const limit = clampLimit(input.limit, 20, 200);
    const query = input.query?.trim().slice(0, 500) ?? '';
    if (!query) {
      const rows = await db<MemoryRow[]>`
        SELECT ${db.unsafe(MEMORY_COLS)} FROM knowledge_memories m
        WHERE org_id = ${input.orgId} AND owner_kind = ${input.owner.kind} AND owner_id = ${input.owner.id} ${shared}
        ORDER BY ${projectTier} created_at DESC LIMIT ${limit}`;
      return { memories: rows.map(toMemory), mode: requested, fallback: null };
    }
    const plan = await retrievalPlan(input.orgId, query, requested);
    const pool = plan.vector ? Math.min(200, Math.max(limit * 2, 30)) : limit;
    const fulltext = () => {
      const prefix = prefixTsQuery(query) ?? '';
      return db<MemoryRow[]>`
        WITH q AS (SELECT websearch_to_tsquery('hive', ${query}) AS web, to_tsquery('hive', ${prefix}) AS pre)
        SELECT ${db.unsafe(MEMORY_COLS)} FROM knowledge_memories m, q
        WHERE m.org_id = ${input.orgId} AND m.owner_kind = ${input.owner.kind} AND m.owner_id = ${input.owner.id} ${shared}
          AND (m.search @@ q.web OR (numnode(q.pre) > 0 AND m.search @@ q.pre))
        ORDER BY ${projectTier} ts_rank_cd(m.search, q.web) * 2 + ts_rank(m.search, q.pre) DESC, m.created_at DESC
        LIMIT ${pool}`;
    };
    if (!plan.vector) return { memories: (await fulltext()).map(toMemory), mode: plan.mode, fallback: plan.fallback };
    const vector = plan.vector;
    const floor = input.minScore ?? plan.minSimilarity;
    const semanticRows = () => semanticMemories(db, input, pendingFor, vector, floor, pool);
    if (plan.mode === 'semantic') return { memories: rankByProject((await semanticRows()).map(toMemory), projectId).slice(0, limit), mode: 'semantic', fallback: null };
    const [ft, sem] = await Promise.all([fulltext(), semanticRows()]);
    const byId = new Map<Id, MemoryRow>();
    for (const r of [...ft, ...sem]) if (!byId.has(r.id)) byId.set(r.id, r);
    const fused = fuseRrf([
      { retriever: 'fulltext', ids: ft.map((r) => r.id) },
      { retriever: 'semantic', ids: sem.map((r) => r.id) },
    ]);
    const ranked = rankByProject(
      fused.map((f) => toMemory(byId.get(f.id)!)),
      projectId,
    );
    return { memories: ranked.slice(0, limit), mode: 'hybrid', fallback: null };
  }

  return {
    recallDetailed,
    async recall(input: Parameters<KnowledgeService['recall']>[0]): Promise<MemoryItem[]> {
      return (await recallDetailed(input)).memories;
    },
  };
}

export function createMemoryStore(deps: Pick<KnowledgeDeps, 'ctx' | 'db'>) {
  const { ctx, db } = deps;

  async function memoryAudienceOf(m: MemoryItem): Promise<Audience> {
    if (m.visibility === 'pending') return { users: m.pendingFor ? [m.pendingFor] : [] };
    if (m.owner.kind !== 'agent' || m.visibility !== 'owner') return memoryAudience(m);
    const agent = await ctx.services
      .optional('agents')
      ?.getAgent(m.owner.id)
      .catch(() => null);
    const ownerId = agent ? (agent.ownerId ?? agent.authorId) : null;
    return { users: ownerId ? [ownerId] : [] };
  }

  async function emitMemory(memory: MemoryItem, change: 'created' | 'updated' | 'deleted'): Promise<void> {
    await ctx.bus.emit('knowledge.memory.changed', { memory, change }, { audience: await memoryAudienceOf(memory) });
  }

  return {
    async remember(input: RememberInput): Promise<MemoryItem> {
      const content = input.content.trim();
      if (!content) throw badRequest(sm('contentRequired'));
      if (content.length > MAX_MEMORY) throw badRequest(sm('entryMostCharacters', { MAX_MEMORY }));
      if (!UUID_RE.test(input.owner.id)) throw badRequest(sm('invalidMemoryOwner'));
      const uuidOrNull = (v: Id | null | undefined): Id | null => (v && UUID_RE.test(v) ? v : null);
      const pendingFor = input.owner.kind === 'agent' ? uuidOrNull(input.pendingFor) : null;
      const tags = normalizeTags(input.tags);
      const visibility: MemoryVisibility = pendingFor ? 'pending' : input.owner.kind === 'agent' ? (input.visibility === 'pending' ? 'owner' : (input.visibility ?? 'team')) : 'owner';
      const [row] = await db<MemoryRow[]>`
        INSERT INTO knowledge_memories (org_id, owner_kind, owner_id, content, tags, visibility, project_id, source_run_id, pending_user_id)
        VALUES (${input.orgId}, ${input.owner.kind}, ${input.owner.id}, ${content}, ${tags}::text[], ${visibility},
          ${uuidOrNull(input.projectId)}, ${uuidOrNull(input.sourceRunId)}, ${pendingFor})
        RETURNING ${db.unsafe(MEMORY_COLS)}`;
      const memory = toMemory(row!);
      await emitMemory(memory, 'created');
      return memory;
    },

    async getMemory(input: { orgId: Id; owner: MemoryOwner; memoryId: Id }): Promise<MemoryItem | null> {
      if (!UUID_RE.test(input.memoryId)) return null;
      const [row] = await db<MemoryRow[]>`
        SELECT ${db.unsafe(MEMORY_COLS)} FROM knowledge_memories
        WHERE id = ${input.memoryId} AND org_id = ${input.orgId} AND owner_kind = ${input.owner.kind} AND owner_id = ${input.owner.id}`;
      return row ? toMemory(row) : null;
    },

    async forget(input: { orgId: Id; owner: MemoryOwner; memoryId: Id; sharedOnly?: boolean }): Promise<boolean> {
      if (!UUID_RE.test(input.memoryId)) return false;
      const [row] = await db<MemoryRow[]>`
        DELETE FROM knowledge_memories
        WHERE id = ${input.memoryId} AND org_id = ${input.orgId} AND owner_kind = ${input.owner.kind} AND owner_id = ${input.owner.id}
          AND visibility <> 'pending' ${input.sharedOnly ? db`AND visibility = 'team'` : db``}
        RETURNING ${db.unsafe(MEMORY_COLS)}`;
      if (!row) return false;
      await emitMemory(toMemory(row), 'deleted');
      return true;
    },

    async updateMemory(input: { orgId: Id; owner: MemoryOwner; memoryId: Id; content?: string; tags?: string[]; visibility?: MemoryVisibility; sharedOnly?: boolean }): Promise<MemoryItem | null> {
      if (!UUID_RE.test(input.memoryId)) return null;
      const content = input.content?.trim();
      if (content !== undefined && !content) throw badRequest(sm('contentRequired'));
      if (content && content.length > MAX_MEMORY) throw badRequest(sm('entryMostCharacters', { MAX_MEMORY }));
      const tags = input.tags ? normalizeTags(input.tags) : null;
      const [row] = await db<MemoryRow[]>`
        UPDATE knowledge_memories SET
          content = coalesce(${content ?? null}, content),
          tags = coalesce(${tags ? tags : null}::text[], tags),
          visibility = CASE WHEN owner_kind = 'agent' THEN coalesce(${input.visibility ?? null}, visibility) ELSE visibility END
        WHERE id = ${input.memoryId} AND org_id = ${input.orgId} AND owner_kind = ${input.owner.kind} AND owner_id = ${input.owner.id}
          AND visibility <> 'pending' ${input.sharedOnly ? db`AND visibility = 'team'` : db``}
        RETURNING ${db.unsafe(MEMORY_COLS)}`;
      if (!row) return null;
      const memory = toMemory(row);
      await emitMemory(memory, 'updated');
      return memory;
    },

    async resolvePendingMemory(input: { orgId: Id; userId: Id; memoryId: Id; choice: PendingMemoryChoice }): Promise<{ memory: MemoryItem; previous: MemoryItem } | null> {
      if (!UUID_RE.test(input.memoryId) || !UUID_RE.test(input.userId)) return null;
      const result = await db.begin(async (tx) => {
        const [before] = await tx<MemoryRow[]>`
          SELECT ${tx.unsafe(MEMORY_COLS)} FROM knowledge_memories
          WHERE id = ${input.memoryId} AND org_id = ${input.orgId} AND visibility = 'pending' AND pending_user_id = ${input.userId}
          FOR UPDATE`;
        if (!before) return null;
        const previous = toMemory(before);
        const [row] =
          input.choice === 'discard'
            ? await tx<MemoryRow[]>`DELETE FROM knowledge_memories WHERE id = ${input.memoryId} RETURNING ${tx.unsafe(MEMORY_COLS)}`
            : input.choice === 'team'
              ? await tx<MemoryRow[]>`
                  UPDATE knowledge_memories SET visibility = 'team', pending_user_id = NULL
                  WHERE id = ${input.memoryId} RETURNING ${tx.unsafe(MEMORY_COLS)}`
              : await tx<MemoryRow[]>`
                  UPDATE knowledge_memories SET owner_kind = 'user', owner_id = ${input.userId}, visibility = 'owner', pending_user_id = NULL
                  WHERE id = ${input.memoryId} RETURNING ${tx.unsafe(MEMORY_COLS)}`;
        return row ? { memory: toMemory(row), previous } : null;
      });
      if (!result) return null;
      await ctx.bus.emit('knowledge.memory.changed', { memory: result.previous, change: 'deleted' }, { audience: { users: [input.userId] } });
      if (input.choice !== 'discard') await emitMemory(result.memory, 'created');
      await ctx.audit({
        orgId: input.orgId,
        actor: { kind: 'user', id: input.userId },
        action: 'knowledge.memory.pending_resolved',
        target: input.memoryId,
        data: { choice: input.choice, agentId: result.previous.owner.id },
      });
      return result;
    },
  };
}
