# Web module: `knowledge`

UI for PLAN §10 (server: `apps/server/src/modules/knowledge/README.md`). Nav: Wiedza (50).

| route | page |
|---|---|
| `/knowledge?scope&projectId&type&tag&q` | `DocsPage` — tree (scope → project → type, tags), list, full-text search with highlights |
| `/knowledge/new?scope&projectId&type` | `DocEditorPage` — markdown editor + preview / side-by-side, tags, scope, „Link do dokumentu”, Ctrl+S |
| `/knowledge/doc/$docId` | `DocPage` — rendered doc, links, backlinks, history tab (`HistoryPanel`: line diff, restore) |
| `/knowledge/doc/$docId/edit` | `DocEditorPage` — optimistic concurrency (409) + banner when someone else saves |
| `/knowledge/memory` | `MemoryPage` — „Moja pamięć” (remember / recall / edit / forget) |
| `/knowledge/rules` | `RulesPage` — project rules, org guidelines on/off per project, preview of what agents get |
| `/knowledge/mcp` | `McpPage` — personal tokens (core `/api/me/tokens`) + Claude Code config snippets, tool list |

- `KnowledgeRealtime` (module `Background`) invalidates `['knowledge', …]` queries on
  `knowledge.doc.changed`, `knowledge.memory.changed`, `knowledge.rules.changed`.
- Pure helpers with tests: `diff.ts` (LCS line diff, collapse, snippet highlight, tags), `labels.ts`.
- Internal markdown links (`/knowledge/doc/<id>`) are routed in-app (`useInternalLinkHandler`).
