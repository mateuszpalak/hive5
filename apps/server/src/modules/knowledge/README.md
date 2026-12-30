# Server module: `knowledge`

Knowledge: the organization's "second brain" (PLAN §10). Owner: knowledge module. Web UI: `apps/web/src/modules/knowledge`.

## What it does

- **Documents** (`knowledge_docs`): scope `org | project | user (private) | agent`, type
  `note | prd | adr | acceptance_criteria | guideline | artifact (| memory)`, markdown body, tags,
  author (user / agent / system: who created it, an edit does not change it), version. Every change stores a full snapshot in
  `knowledge_doc_versions` (history, diff and restore in the UI). Optimistic concurrency with
  `expectedVersion` (409 on conflict). No-op saves do not create versions.
- **Links** (`knowledge_links`): explicit `links` plus links found in the body:
  `[text](/knowledge/doc/<id>)` and `[[<id>]]` / `[[<id>|label]]`. Backlinks are computed from it.
  Unknown / foreign-org ids are dropped.
- **Search**: generated `tsvector` (config `hive` = simple + unaccent; weights title A, tags B, body C)
  + `websearch_to_tsquery` + prefix query (search-as-you-type) + `pg_trgm` word similarity on titles
  (typos). Snippets via `ts_headline` with private markers → `**hit**` in plain text.
- **Semantic / hybrid search** (`semantic/`, see below): local embeddings
  (`Xenova/multilingual-e5-small`, 384 dims, PL+EN) of document and memory chunks in pgvector;
  hybrid = full-text + vector fused with reciprocal rank fusion. Default for UI search,
  `search`/`recall` (agents' `search_knowledge`/`recall` tools) and MCP when the org has it on;
  full-text fallback whenever the model is unavailable.
- **Access control** (`access.ts`, pure + unit tested; SQL mirror `visibleSql`):
  org/project docs: all members and agents; private docs: owner and agents acting on the owner's
  behalf (`actingUserId`); agent docs: the agent and org members (read). Guidelines in org/project
  scope: admins only, never agents. Marketplace-sourced docs are read-only.
- **Memories** (`knowledge_memories`): `remember/recall/forget` per user and per agent, full-text.
  PLQ-414 (migration 703): `visibility`: new agent memories are `team` (shared with everyone who
  calls the agent), memories from before are `owner` (the agent's owner only, until shared);
  `recall({ sharedOnly })` for runs of other people. User memories are always `owner`.
  PLQ-610 (migration 708, D66, amends D10): every memory may carry `project_id` and
  `source_run_id` (plain uuids, old rows NULL); `recall({ projectId })` ranks that project first,
  then memories without a project, then other projects (a ranking, never a filter). An agent memory
  written in a DM / group DM is `pending` with `pending_user_id` = the person who asked: only that
  person sees it (list, events), no run recalls it, the agent's owner and admins can't edit or
  delete it; `resolvePendingMemory` decides it (`team` / `personal` = moved into that person's own
  memory / `discard`). D152 (PLQ-868, migration 706): from anyone but the agent's owner, `team`, a new
  entry, an edit or a removal is an owner-only suggestion (`change: { kind, memoryId }` for the last
  two); accepting it with `{ visibility: 'team' }` applies it. Knowledge documents, rules and the code index stay org-wide.
- **Guidelines**: installed marketplace guidelines (`marketplace.getInstalled({kind:'guideline'})`)
  are materialized as read-only org guideline docs (`source='marketplace'`), synced on
  `marketplace.installed|updated|uninstalled`, on startup and lazily in `guidelinesFor`. Projects
  can switch off org guidelines (`knowledge_project_settings.disabled_guideline_ids`).
  `guidelinesFor(projectId, orgId)` returns org + project guideline docs and one markdown block.
- **Realtime**: `knowledge.doc.changed` (audience: org, or the owner for private docs),
  `knowledge.memory.changed`, `knowledge.rules.changed` (declared in `types.ts`).
- **MCP server** `POST /mcp` (streamable HTTP, stateless, JSON responses): see below.

## Service

`ctx.services.knowledge` implements `KnowledgeService` from `@hive/contracts` plus (see
`KnowledgeServiceImpl` in `types.ts`, not in the shared contract): `readDoc`, `deleteDoc`, `forget`.
Optional input fields (now part of `packages/contracts`): `KnowledgeSearchInput.actingUserId`,
`KnowledgeWriteInput.expectedVersion | message | actingUserId`.

Agents module: search/write as `{ kind: 'agent', id }` with `actingUserId` = user the run acts for;
inject `guidelinesFor(projectId, orgId).text` and `recall({ owner: { kind: 'user', id: actingUserId } })`
into instructions.

## REST (`/api/knowledge`)

| method | path | |
|---|---|---|
| GET | `/docs?scope&projectId&ownerId&type&tag&limit` | summaries (no body; `excerpt`, `authorName`, `source`) |
| GET | `/search?q&scopes=a,b&types=a,b&projectId&limit&mode&minScore` | `{ hits: KnowledgeSearchHit[], mode, fallback }`: `mode` = fulltext \| semantic \| hybrid (default: org setting); hits carry `score` (0..1) and `matchedBy` |
| GET | `/tree`, `/tags` | counts per scope/project/type; tag cloud |
| POST | `/docs` | `{ scope: {kind:'org'} \| {kind:'project',projectId} \| {kind:'user'} \| {kind:'agent',agentId}, type, title, body, tags, links, message? }` |
| GET/PATCH/DELETE | `/docs/:id` | detail with links, backlinks, `canEdit/canDelete`; PATCH takes `expectedVersion` |
| GET | `/docs/:id/versions` | full snapshots, newest first |
| POST | `/docs/:id/versions/:v/restore` | saves the old content as a new version |
| GET/POST | `/memories[?agentId&q&mode&minScore]` | own memories (or an agent's: read for members, write for admins and the agent's owner; owner-only agent memories only for the owner); GET → `{ memories, mode, fallback, canShare }` |
| PATCH/DELETE | `/memories/:id[?agentId]` | PATCH `{ visibility: 'team' }` = "Share with team" (the agent's owner only; accepts a suggestion). With `agentId`, a non-owner admin's POST / PATCH / DELETE stores a suggestion (D152); an agent of another org is 404 |
| POST | `/memories/:id/resolve` | `{ choice: 'team' \| 'personal' \| 'discard' }` for a `pending` memory, only by the person it waits for (404 for anyone else); → `{ memory }` (null after discard) |
| GET | `/projects/:projectId/rules` | org guidelines (+enabled), project rules, merged text, `canManage` |
| PUT | `/projects/:projectId/rules/disabled` | `{ ids }` (admin) |
| GET | `/guidelines?projectId` | exactly what agents get |
| GET | `/mcp-info` | MCP URL + tool list for the UI |
| GET | `/code` | `CodeIndexOverview`: every active project with its repository source, `CodeRepoStatus`, files/chunks/embedded, skip reasons, limits, `canManage` |
| PUT | `/code/:projectId` | `{ enabled }` (admin): opt in / out; off wipes files, chunks and the mirror |
| POST | `/code/:projectId/sync` | queue a sync now (admin) |
| GET | `/code/search?q&projectId&language&path&mode&limit` | `CodeSearchResult` (hits: path, line range, symbol, snippet, GitHub link, score, matchedBy) |
| GET | `/code/file?projectId&path&start&end` | `{ file: CodeFileContent }`: indexed files only, at the indexed commit, ≤ 400 lines |
| GET | `/semantic` | `{ status: SemanticStatus, canManage }` (model, phase, indexed/total/pending, chunks, lastError) |
| PUT | `/semantic/settings` | `{ semanticEnabled }` (admin): per-org switch |
| POST | `/semantic/reindex` | re-embed everything of the org in the background (admin) |

Code: `routes/index.ts` registers one file per resource (`docs.ts`, `memories.ts`, `rules.ts`,
`semantic.ts`, `code.ts`, `mcp-info.ts`); `routes/access.ts` holds the guards and
`routes/schemas.ts` the zod schemas.

## MCP

`POST /mcp`, `Authorization: Bearer <personal API token>` (header only; cookies are ignored),
optional `x-hive-org` header / `?orgId=` (default: user's first org). GET/DELETE → 405 (stateless).
Tools: `search_knowledge`, `read_doc`, `write_doc`, `search_code`, `read_code`, `remember`, `recall`, `get_guidelines`,
`list_projects`, `list_tasks` (uses `ctx.services.tasks.listTasks(filter)` when the tasks module
provides it; otherwise the tool returns a "module unavailable" error). No tool decides for a person
or changes autonomy, and the REST routes that do refuse the token (D151).

```bash
claude mcp add --transport http --scope user hive https://<server>/mcp --header "Authorization: Bearer hive_…"
```

## Semantic search (`semantic/`)

| file | |
|---|---|
| `embed-worker.ts` | worker thread running `@huggingface/transformers` (`feature-extraction`, mean pooling, normalized; ONNX q8 on CPU, 2 threads) |
| `embedder.ts` | `EmbeddingBackend` (worker backend: spawn/respawn, timeouts, safe close) and `Embedder`: lazy load, error + exponential retry backoff, one call at a time, **queries jump ahead of indexing batches**, LRU of query vectors, `embedQuery` returns null when not ready (→ full-text) |
| `chunking.ts` | markdown → paragraphs → chunks of ≤1500 chars with 200 chars overlap (max 200 per source); title + tags are embedded with every doc chunk; `CHUNKER_VERSION` is part of the index key |
| `index.ts` | `createSemanticIndex`: org settings, background indexer, query vectors, status (+ `knowledge.embeddings.status` events) |
| `rrf.ts` | reciprocal rank fusion (k = 60) with normalized scores |
| `fake-embedder.ts` | deterministic bag-of-words model with synonyms (tests, `HIVE_EMBEDDINGS=fake`) |
| `config.ts` | environment switches, backend factory hook for tests |

**Indexing** is derived, not event-sourced: `knowledge_docs.embed_hash` / `knowledge_memories.embed_hash`
(generated md5 of the embedded text) vs `knowledge_embedding_state(content_hash, index_key)`. Missing or
different = stale → the background loop embeds it (newest first, 16 sources per pass, yields between
passes). `knowledge.doc.changed` / `knowledge.memory.changed` only wake the loop; a 60 s poll catches
anything else (marketplace sync, SQL). Backfill after deploy, model/chunker change and "Rebuild index"
are the same mechanism. Deleted sources lose their chunks by FK cascade. Sources whose embedding fails
while the model works are skipped for 30 min.

**Query**: semantic retriever = HNSW (`vector_cosine_ops`, `hnsw.iterative_scan = relaxed_order`,
`ef_search = 200`) over chunks joined with the same visibility/scope/type filters as full-text, best
chunk per doc, similarity floor `minScore` (default 0.76 for e5; unrelated texts score ~0.7–0.78).
Hybrid fetches `max(30, 2×limit)` candidates from each retriever and fuses ranks; the snippet is the
full-text headline when available, else the best chunk.

**Environment** (server-wide): `HIVE_EMBEDDINGS=on|off|fake`, `HIVE_EMBEDDING_MODEL`, `HIVE_EMBEDDING_DTYPE`
(`q8`), `HIVE_EMBEDDING_THREADS` (2), `HIVE_EMBEDDING_CACHE_DIR` (default `<HIVE_DATA_DIR>/models`),
`HIVE_EMBEDDINGS_OFFLINE=1`, `HIVE_EMBEDDING_MIN_SIMILARITY`. The model (~120 MB) is downloaded from
Hugging Face on first start. In tests embeddings are off unless a test installs a backend factory
(`setEmbeddingBackendFactory`). Real-model test: `HIVE_TEST_REAL_EMBEDDINGS=1 npx vitest run --project server
apps/server/src/modules/knowledge/semantic/real-model.test.ts` (cache: `HIVE_EMBEDDING_CACHE_DIR`, default `<repo>/data/models`).

## Code index (`code/`)

Answers "is the code of a project repository in Knowledge?". PLQ-454 (D36): indexing is switched on
per repository (`project_repos`, Knowledge → Code). A new primary repository of a project starts
switched on, every other repository starts off; repositories that existed before migration 705 keep
the project's old switch on the primary repository and start off otherwise.

| file | |
|---|---|
| `git.ts` | repository source from a `ProjectRepo` (`github` / `url` / `path`; same source keys as the per-project index, so moved indexes are kept), `CodeMirror`: shallow (depth 1, no tags) bare mirror `<HIVE_DATA_DIR>/code-index/<repoId>.git` (a pre-PLQ-454 `<projectId>.git` mirror is adopted by the primary repository on start; mirrors of repositories no longer indexed are pruned), `ls-remote` head check, `ls-tree`, streamed `cat-file --batch`, single-file read. Org GitHub token only via `GIT_CONFIG_*` env. |
| `files.ts` | language detection, skip rules (deps/build dirs, lock files, minified/maps, unsupported extensions, size), binary + minified content checks |
| `chunker.ts` | parser-free language-aware chunking: cuts at top-level declarations (keeps leading comments/decorators), packs small neighbours, descends into members of large units (class line kept as `context`), markdown by headings; ≤ 60 lines / 1800 chars, ≤ 200 chunks per file; `CODE_CHUNKER_VERSION` is part of the stored source key |
| `index.ts` | `createCodeIndex`: settings, sync loop (manual queue first, then due repos), incremental store by blob SHA, `embedPending` (registered on the semantic index via `addIndexer`; runs only when docs and memories are up to date), search (full-text / semantic / hybrid RRF, ≤ 2 chunks per file), read, status events `knowledge.code.status` |
| `config.ts` | `HIVE_CODE_INDEX`, `HIVE_CODE_INDEX_MAX_FILE_KB`, `_MAX_FILES`, `_MAX_TOTAL_MB`, `_INTERVAL_MIN` |

- **Access**: the code of a project is as visible as its documents: every org member and every agent
  of the org (core has no project ACL). Switching is admin only (audited: `knowledge.code.settings`,
  target = repository). Routes: `PUT /code/repos/:repoId`, `POST /code/repos/:repoId/sync`; the
  older `PUT /code/:projectId` and `POST /code/:projectId/sync` act on the project's primary repository.
- **Repository filter**: `search` / `read` (REST `repoId` / `repo`, tools `search_code` / `read_code`
  with `repo`) take a repository id, slug (in the project, or unique in the org) or GitHub name;
  unknown or ambiguous references are refused. `read` with only a project tries the primary
  repository first, then the others.
- **Freshness**: scheduled check every `HIVE_CODE_INDEX_INTERVAL_MIN` (cheap `ls-remote`; fetch only
  when the head moved), `project.repos.updated` (rows for new repositories, re-sync of the enabled
  ones, a different source wipes the index, mirrors of deleted repositories are removed), GitHub
  `pull_request.closed` with `merged` (`integration.event`, matched on `project_repos.github_repo`)
  and the "Synchronizuj" button.
- **Vectors**: same model / index key as documents; chunks start with `embedding = NULL` and are
  embedded in the background; a model change nulls stale vectors on start. Orgs with semantic search
  off keep code full-text only.
- **Service**: `searchCode` / `readCode` on the knowledge service (optional in the `KnowledgeService`
  contract); agents get `search_code` / `read_code` tools.

## Module switch (D86, PLQ-640)

An optional module. While an admin has it off in the org: `/api/knowledge` answers 404
`module_off`; `/mcp` does not list the knowledge base and code tools (`search_knowledge`,
`read_doc`, `write_doc`, `search_code`, `read_code`) and refuses them; runs get no knowledge base or
code tools (`search_knowledge`, `read_knowledge`, `write_knowledge`, `search_code`, `read_code`)
and the system prompt does not point to them; chat "Save to knowledge" and canvas "Publish to
knowledge" refuse with `module_off`; the code index does not sync or embed the org's repositories
(the scheduler reads `org_modules` in SQL). Memory (`remember` / `recall`, preloaded memories,
lessons) and guidelines stay: they belong to the agents (D10, D16) and to the org's rules, and
leaving guidelines out could widen what an agent does. The semantic indexer keeps embedding (local,
memories still use it). Data is kept; turning it on restores everything.

## Migrations

`700_knowledge_init.sql`: tables `knowledge_docs`, `knowledge_doc_versions`, `knowledge_links`,
`knowledge_memories`, `knowledge_project_settings`; function `knowledge_tags_text`.
`701_knowledge_semantic.sql`: `embed_hash` generated columns, `knowledge_chunks` (vector(384) + HNSW),
`knowledge_embedding_state`, `knowledge_settings`.
`702_knowledge_code.sql`: `knowledge_code_repos` (per-project opt-in + status), `knowledge_code_files`
(path, language, blob SHA), `knowledge_code_chunks` (line range, symbol, context, generated tsvector
with identifier splitting via `knowledge_code_words`, nullable vector(384) + HNSW, partial index of the
embedding backlog).
`705_knowledge_code_per_repo.sql`, PLQ-454: `knowledge_code_repos` keyed by `repo_id` (FK to
`project_repos`), `repo_id` on files and chunks; a project's row moves to its primary repository with
its files and vectors, rows of projects without a repository are dropped, every other existing
repository gets a row that is off.
`709_knowledge_embed_hash_search_path.sql`, PLQ-938: `knowledge_doc_embed_hash` and
`knowledge_memory_embed_hash` call `public.knowledge_tags_text`, because `pg_dump` restores with an empty
`search_path`. Stored hashes stay as they are, so nothing is embedded again.

`backup-restore.test.ts` dumps and restores a migrated database with the real `pg_dump`, `pg_restore`
and `psql` 17. It looks for them in `HIVE_TEST_PG_BIN_DIR`, or when that is not set in
`/usr/lib/postgresql/17/bin` and on `PATH`. Without them it is skipped on a developer machine and fails in CI.

## Next iteration

- semantic search over chat messages (`ChatService.searchMessages`) could reuse `semantic/` once an
  embeddings service is part of `packages/contracts`,
- A2A protocol,
- per-project membership (today every org member sees every project's docs; core has no project ACL).
