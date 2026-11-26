import { HYBRID_RRF_K, type SearchRetriever } from '@hive/contracts';

export interface RankedList {
  retriever: SearchRetriever;
  /** ids in rank order (best first); duplicates after the first occurrence are ignored */
  ids: readonly string[];
}

export interface FusedItem {
  id: string;
  /** raw reciprocal rank fusion score Σ 1 / (k + rank) */
  rrf: number;
  /** rrf divided by the best possible score (first in every list) → 0..1 */
  score: number;
  matchedBy: SearchRetriever[];
  /** 1-based rank per retriever */
  ranks: Partial<Record<SearchRetriever, number>>;
}

/**
 * Reciprocal rank fusion (Cormack et al. 2009): every list contributes 1 / (k + rank) for each
 * item. Rank based, so the incomparable scores of full-text (ts_rank) and vector similarity never
 * have to be calibrated against each other. Ties are broken by the best single rank, then by the
 * order of the first list.
 */
export function fuseRrf(lists: readonly RankedList[], k = HYBRID_RRF_K): FusedItem[] {
  const items = new Map<string, FusedItem & { best: number; order: number }>();
  let order = 0;
  for (const list of lists) {
    const seen = new Set<string>();
    let rank = 0;
    for (const id of list.ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      rank += 1;
      let item = items.get(id);
      if (!item) {
        item = { id, rrf: 0, score: 0, matchedBy: [], ranks: {}, best: Infinity, order: order++ };
        items.set(id, item);
      }
      item.rrf += 1 / (k + rank);
      if (!item.matchedBy.includes(list.retriever)) item.matchedBy.push(list.retriever);
      item.ranks[list.retriever] = Math.min(item.ranks[list.retriever] ?? Infinity, rank);
      item.best = Math.min(item.best, rank);
    }
  }
  const lanes = lists.filter((l) => l.ids.length > 0).length;
  const max = lanes > 0 ? lanes / (k + 1) : 1;
  return [...items.values()]
    .sort((a, b) => b.rrf - a.rrf || a.best - b.best || a.order - b.order)
    .map(({ best: _b, order: _o, ...item }) => ({ ...item, score: Math.min(1, item.rrf / max) }));
}
