import { ModelUnavailableError, toSqlVector, type Embedder } from '../semantic/embedder.ts';
import { codeEmbedText } from './chunker.ts';
import type { CodeDeps } from './deps.ts';

const FAILED_RETRY_MS = 30 * 60_000;

export function createCodeEmbedder(deps: CodeDeps, embedBatchSize: number) {
  const { db, log, indexKey, moduleOn } = deps;
  const failedChunks = new Map<string, number>();

  return async function embedPending(embedder: Embedder): Promise<number> {
    const now = Date.now();
    for (const [id, until] of failedChunks) if (until <= now) failedChunks.delete(id);
    const skip = [...failedChunks.keys()];
    const rows = await db<{ id: string; path: string; symbol: string | null; context: string | null; content: string }[]>`
      SELECT c.id, c.path, c.symbol, c.context, c.content
      FROM knowledge_code_chunks c
      JOIN knowledge_code_repos k ON k.repo_id = c.repo_id AND k.enabled
      LEFT JOIN knowledge_settings ks ON ks.org_id = c.org_id
      WHERE c.embedding IS NULL AND coalesce(ks.semantic_enabled, true) AND ${moduleOn()}
        AND NOT (c.id = ANY(${skip}::bigint[]))
      ORDER BY c.id
      LIMIT ${embedBatchSize}`;
    if (rows.length === 0) return 0;
    let vectors: Float32Array[];
    try {
      vectors = await embedder.embedPassages(rows.map((r) => codeEmbedText(r)));
    } catch (err) {
      if (err instanceof ModelUnavailableError || !embedder.ready) throw err;
      log.warn({ err }, 'embedding code chunks failed; skipped for now');
      for (const r of rows) failedChunks.set(r.id, Date.now() + FAILED_RETRY_MS);
      return rows.length;
    }
    await db.begin(async (tx) => {
      for (const [i, r] of rows.entries()) {
        await tx`UPDATE knowledge_code_chunks SET embedding = ${toSqlVector(vectors[i]!)}::vector, index_key = ${indexKey} WHERE id = ${r.id}`;
      }
    });
    return rows.length;
  };
}
