import { z } from 'zod';
import { envString, type ModuleContext } from '../../sdk.ts';
import { codeIndexConfig } from './code/config.ts';

export const knowledgeSettings = z
  .object({
    HIVE_CODE_INDEX: envString,
    HIVE_CODE_INDEX_MAX_FILE_KB: envString,
    HIVE_CODE_INDEX_MAX_FILES: envString,
    HIVE_CODE_INDEX_MAX_TOTAL_MB: envString,
    HIVE_CODE_INDEX_INTERVAL_MIN: envString,
    HIVE_EMBEDDINGS: envString,
    HIVE_EMBEDDING_MODEL: envString,
    HIVE_EMBEDDING_DTYPE: envString,
    HIVE_EMBEDDINGS_OFFLINE: envString,
    HIVE_EMBEDDING_MIN_SIMILARITY: envString,
    HIVE_EMBEDDING_THREADS: envString,
    HIVE_EMBEDDING_CACHE_DIR: envString,
  })
  .transform((e) => ({ codeIndex: codeIndexConfig(e), embeddingsEnv: e }));
export type KnowledgeSettings = z.output<typeof knowledgeSettings>;
export type KnowledgeContext = ModuleContext<KnowledgeSettings>;
