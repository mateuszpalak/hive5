import type { EmbedderPhase, Id, IsoDate, SemanticStatus } from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import type { SemanticConfig } from './config.ts';
import type { Embedder } from './embedder.ts';
import type { SemanticSettings } from './settings.ts';

export interface SemanticStatusDeps {
  ctx: Pick<ModuleContext, 'db' | 'bus' | 'log'>;
  config: SemanticConfig;
  embedder: Embedder | null;
  indexKey: string;
  throttleMs: number;
  settings(orgId: Id): Promise<SemanticSettings>;
}

export function createSemanticStatus(deps: SemanticStatusDeps) {
  const { ctx, config, embedder, indexKey, throttleMs, settings } = deps;
  const { db, log } = ctx;
  const lastStatusAt = new Map<Id, number>();

  function phase(): EmbedderPhase {
    if (!embedder) return 'disabled';
    const s = embedder.state;
    return s === 'closed' ? 'disabled' : s;
  }

  async function status(orgId: Id): Promise<SemanticStatus> {
    const s = await settings(orgId);
    const [row] = await db<{ total: number; indexed: number; chunks: number; updatedAt: IsoDate | null }[]>`
      SELECT
        (SELECT count(*) FROM knowledge_docs WHERE org_id = ${orgId})::int
          + (SELECT count(*) FROM knowledge_memories WHERE org_id = ${orgId})::int AS total,
        (SELECT count(*) FROM knowledge_docs d JOIN knowledge_embedding_state st ON st.doc_id = d.id
          WHERE d.org_id = ${orgId} AND st.content_hash = d.embed_hash AND st.index_key = ${indexKey})::int
          + (SELECT count(*) FROM knowledge_memories m JOIN knowledge_embedding_state st ON st.memory_id = m.id
          WHERE m.org_id = ${orgId} AND st.content_hash = m.embed_hash AND st.index_key = ${indexKey})::int AS indexed,
        (SELECT count(*) FROM knowledge_chunks WHERE org_id = ${orgId})::int AS chunks,
        (SELECT max(indexed_at) FROM knowledge_embedding_state WHERE org_id = ${orgId}) AS updated_at`;
    const total = row?.total ?? 0;
    const indexed = embedder ? (row?.indexed ?? 0) : 0;
    return {
      model: embedder?.model ?? config.model,
      dimensions: embedder?.dimensions ?? 384,
      ready: !!embedder?.ready,
      indexed,
      total,
      pending: embedder && s.semanticEnabled ? Math.max(0, total - indexed) : 0,
      lastError: embedder?.lastError ?? null,
      updatedAt: row?.updatedAt ?? null,
      available: !!embedder,
      unavailableReason: embedder ? '' : config.reason,
      enabled: s.semanticEnabled,
      phase: phase(),
      chunks: row?.chunks ?? 0,
    };
  }

  async function emitStatus(orgId: Id, force = false): Promise<void> {
    const now = Date.now();
    if (!force && now - (lastStatusAt.get(orgId) ?? 0) < throttleMs) return;
    lastStatusAt.set(orgId, now);
    try {
      const s = await status(orgId);
      await ctx.bus.emit('knowledge.embeddings.status', { orgId, status: s }, { audience: { org: orgId } });
    } catch (err) {
      log.debug({ err, orgId }, 'embedding status event failed');
    }
  }

  return { status, emitStatus };
}
