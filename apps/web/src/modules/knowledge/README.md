# Web module: `knowledge`

UI for PLAN §10 (server: `apps/server/src/modules/knowledge/README.md`). Nav: Wiedza (50).

| route | page |
|---|---|
| `/knowledge?scope&projectId&type&tag&q&mode` | `DocsPage` — tree (scope → project → type, tags), list, hybrid search (mode picker: domyślny / hybrydowe / słowa kluczowe / znaczeniowe), badges „słowa” / „znaczenie”, fallback note |
| `/knowledge/new?scope&projectId&type` | `DocEditorPage` — markdown editor + preview / side-by-side, tags, scope, „Link do dokumentu”, Ctrl+S |
| `/knowledge/doc/$docId` | `DocPage` — rendered doc, links, backlinks, history tab (`HistoryPanel`: line diff, restore) |
| `/knowledge/doc/$docId/edit` | `DocEditorPage` — optimistic concurrency (409) + banner when someone else saves |
| `/knowledge/code?q&projectId&mode` | `CodePage` — code search (path:lines, symbol, snippet with line numbers, file dialog, GitHub link), per-project repository status with opt-in switch / „Synchronizuj” (admins), „Co obejmuje wyszukiwanie w Wiedzy”, limits |
| `/knowledge/memory` | `MemoryPage` — „Moja pamięć” (remember / recall / edit / forget) |
| `/knowledge/rules` | `RulesPage` — project rules, org guidelines on/off per project, preview of what agents get |
| `/knowledge/mcp` | `McpPage` — personal tokens (core `/api/me/tokens`) + Claude Code config snippets, tool list |

- Settings panel **Ustawienia → Wiedza** (`SemanticSettingsPanel`): model status, index progress,
  last error; admins switch semantic search for the org and rebuild the index.
- `semantic.tsx`: mode labels, `SearchModeSelect`, `MatchBadges`, `SearchModeNote` (tested in `semantic-ui.test.tsx`).
- `KnowledgeRealtime` (module `Background`) invalidates `['knowledge', …]` queries on
  `knowledge.doc.changed`, `knowledge.memory.changed`, `knowledge.rules.changed`; applies
  `knowledge.embeddings.status` to the semantic status query.
- Pure helpers with tests: `diff.ts` (LCS line diff, collapse, snippet highlight, tags), `labels.ts`.
- Internal markdown links (`/knowledge/doc/<id>`) are routed in-app (`useInternalLinkHandler`).
- `code.tsx`: code index labels, `CoverageList` (what Wiedza search covers — docs, code per project, not chat, not local device copies; also shown in Ustawienia → Wiedza), `CodeLines`, `CodeHitRow` (tested in `code-ui.test.tsx`). Document search shows the top code hits under „W kodzie” (or a note that connected code is not searched).
- `KnowledgeRealtime` applies `knowledge.code.status` to the code overview query.
