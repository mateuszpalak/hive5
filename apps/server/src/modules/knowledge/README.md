# Server module: `knowledge`

Wiedza — „second brain” organizacji (PLAN §10). Owner: knowledge module. Web UI: `apps/web/src/modules/knowledge`.

## What it does

- **Documents** (`knowledge_docs`): scope `org | project | user (private) | agent`, type
  `note | prd | adr | acceptance_criteria | guideline | artifact (| memory)`, markdown body, tags,
  author (user / agent / system), version. Every change stores a full snapshot in
  `knowledge_doc_versions` (history, diff and restore in the UI). Optimistic concurrency with
  `expectedVersion` (409 on conflict). No-op saves do not create versions.
- **Links** (`knowledge_links`): explicit `links` plus links found in the body —
  `[text](/knowledge/doc/<id>)` and `[[<id>]]` / `[[<id>|label]]`. Backlinks are computed from it.
  Unknown / foreign-org ids are dropped.
- **Search**: generated `tsvector` (config `hive` = simple + unaccent; weights title A, tags B, body C)
  + `websearch_to_tsquery` + prefix query (search-as-you-type) + `pg_trgm` word similarity on titles
  (typos). Snippets via `ts_headline` with private markers → `**hit**` in plain text.
- **Access control** (`access.ts`, pure + unit tested; SQL mirror `visibleSql`):
  org/project docs — all members and agents; private docs — owner and agents acting on the owner's
  behalf (`actingUserId`); agent docs — the agent and org members (read). Guidelines in org/project
  scope: admins only, never agents. Marketplace-sourced docs are read-only.
- **Memories** (`knowledge_memories`): `remember/recall/forget` per user and per agent, full-text.
- **Guidelines**: installed marketplace guidelines (`marketplace.getInstalled({kind:'guideline'})`)
  are materialized as read-only org guideline docs (`source='marketplace'`), synced on
  `marketplace.installed|updated|uninstalled`, on startup and lazily in `guidelinesFor`. Projects
  can switch off org guidelines (`knowledge_project_settings.disabled_guideline_ids`).
  `guidelinesFor(projectId, orgId)` returns org + project guideline docs and one markdown block.
- **Realtime**: `knowledge.doc.changed` (audience: org, or the owner for private docs),
  `knowledge.memory.changed`, `knowledge.rules.changed` (declared in `types.ts`).
- **MCP server** `POST /mcp` (streamable HTTP, stateless, JSON responses) — see below.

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
| GET | `/search?q&scopes=a,b&types=a,b&projectId&limit` | `{ hits: KnowledgeSearchHit[] }` |
| GET | `/tree`, `/tags` | counts per scope/project/type; tag cloud |
| POST | `/docs` | `{ scope: {kind:'org'} \| {kind:'project',projectId} \| {kind:'user'} \| {kind:'agent',agentId}, type, title, body, tags, links, message? }` |
| GET/PATCH/DELETE | `/docs/:id` | detail with links, backlinks, `canEdit/canDelete`; PATCH takes `expectedVersion` |
| GET | `/docs/:id/versions` | full snapshots, newest first |
| POST | `/docs/:id/versions/:v/restore` | saves the old content as a new version |
| GET/POST | `/memories[?agentId]` | own memories (or an agent's: read for members, write for admins) |
| PATCH/DELETE | `/memories/:id[?agentId]` | |
| GET | `/projects/:projectId/rules` | org guidelines (+enabled), project rules, merged text, `canManage` |
| PUT | `/projects/:projectId/rules/disabled` | `{ ids }` (admin) |
| GET | `/guidelines?projectId` | exactly what agents get |
| GET | `/mcp-info` | MCP URL + tool list for the UI |

## MCP

`POST /mcp`, `Authorization: Bearer <personal API token>` (header only — cookies are ignored),
optional `x-hive-org` header / `?orgId=` (default: user's first org). GET/DELETE → 405 (stateless).
Tools: `search_knowledge`, `read_doc`, `write_doc`, `remember`, `recall`, `get_guidelines`,
`list_projects`, `list_tasks` (uses `ctx.services.tasks.listTasks(filter)` when the tasks module
provides it; otherwise the tool returns a "module unavailable" error).

```bash
claude mcp add --transport http --scope user hive https://<server>/mcp --header "Authorization: Bearer hive_…"
```

## Migrations

`700_knowledge_init.sql` — tables `knowledge_docs`, `knowledge_doc_versions`, `knowledge_links`,
`knowledge_memories`, `knowledge_project_settings`; function `knowledge_tags_text`.

## Next iteration

- semantic search (pgvector embeddings column + hybrid ranking),
- A2A protocol,
- per-project membership (today every org member sees every project's docs — core has no project ACL).
