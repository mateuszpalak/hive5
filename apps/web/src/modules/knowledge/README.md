# Web module: `knowledge`

UI for PLAN §10 (server: `apps/server/src/modules/knowledge/README.md`). Nav: Knowledge (50).

| route | page |
|---|---|
| `/knowledge?scope&projectId&type&tag&q&mode` | `DocsPage`: tree (scope → project → type, tags), list, hybrid search (mode picker: default / hybrid / keywords / semantic), badges "words" / "meaning", fallback note |
| `/knowledge/new?scope&projectId&type` | `DocEditorPage`: markdown editor + preview / side-by-side, tags, scope, "Link to document", Ctrl+S |
| `/knowledge/doc/$docId` | `DocPage`: a bar with the breadcrumb, Document / History and Edit; the rendered doc and the inspector (`DocInspector`: properties, links and backlinks, the latest versions, who can read it); history tab (`HistoryPanel`: line diff, restore) |
| `/knowledge/doc/$docId/edit` | `DocEditorPage`: optimistic concurrency (409) + banner when someone else saves |
| `/knowledge/code?q&projectId&mode` | `CodePage`: code search (path:lines, symbol, snippet with line numbers, file dialog, GitHub link), per-project repository status with opt-in switch / "Sync" (admins), "What Knowledge search covers", limits |
| `/knowledge/memory` | `MemoryPage`: "My memory" (remember / recall / edit / forget) |
| `/knowledge/rules` | `RulesPage`: project rules, org guidelines on/off per project, preview of what agents get. Both sections have "Marketplace" and "New" (PLQ-634): for the project, "Marketplace" (`MarketplaceRulesDialog`) adds a project-scope copy of a catalog guideline (tags `marketplace`, `marketplace:<slug>`; editable, not updated by the marketplace); for the org it opens the marketplace guideline tab |
| `/knowledge/mcp` | `McpPage`: personal tokens (core `/api/me/tokens`) + Claude Code config snippets, tool list |

- Settings panel **Settings → Connections → Knowledge search** (`SemanticSettingsPanel`): model status, index progress,
  last error; admins switch semantic search for the org and rebuild the index.
- `semantic.tsx`: mode labels, `SearchModeSelect`, `MatchBadges`, `SearchModeNote` (tested in `semantic-ui.test.tsx`).
- `KnowledgeRealtime` (module `Background`) invalidates `['knowledge', …]` queries on
  `knowledge.doc.changed`, `knowledge.memory.changed`, `knowledge.rules.changed`; applies
  `knowledge.embeddings.status` to the semantic status query.
- Pure helpers with tests: `diff.ts` (LCS line diff, collapse, snippet highlight, tags), `labels.ts`.
- Internal markdown links (`/knowledge/doc/<id>`) are routed in-app (`useInternalLinkHandler`).
- `code.tsx`: code index labels, `CoverageList` (what Knowledge search covers: docs, code per project, not chat, plus an info row that local device changes are not indexed; also shown in Settings → Knowledge), `CodeLines`, `CodeHitRow` (tested in `code-ui.test.tsx`). Document search shows the top code hits under "In code" (or a note that connected code is not searched).
- `KnowledgeRealtime` applies `knowledge.code.status` to the code overview query.
