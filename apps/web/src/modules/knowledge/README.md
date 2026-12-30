# Web module: `knowledge`

UI for PLAN §10 (server: `apps/server/src/modules/knowledge/README.md`). Nav: Knowledge (50).

| route | page |
|---|---|
| `/knowledge?scope&projectId&type&tag&q&mode` | `DocsPage`: tree (one list of places; types and tags in the "Filters" fold), list, hybrid search (mode picker: default / hybrid / keywords / semantic), badges "words" / "meaning", fallback note |
| `/knowledge/new?scope&projectId&type` | `DocEditorPage`: a bar (`DocEditorBar`: breadcrumb, Cancel, Save with its shortcut), the title, one row of type / scope / tags (`DocEditorFields`) with "Link to a document" and Edit / Preview / Side by side (side by side from 1024 px), markdown editor + preview, Ctrl+S |
| `/knowledge/doc/$docId` | `DocPage`: a bar with the breadcrumb, Document / History and Edit; the rendered doc and the inspector (`DocInspector`: when it was created, links and backlinks, the latest versions, who can read it); history tab (`HistoryPanel`: line diff, restore) |
| `/knowledge/doc/$docId/edit` | `DocEditorPage`: optimistic concurrency (409) + banner when someone else saves |
| `/knowledge/code?q&projectId&mode` | `CodePage`: code search, hits as cards (`CodeHitCard`: repository, path:lines, symbol, snippet with line numbers, file dialog, GitHub link); beside them the project repositories (`CodeRepos`: status, stats, opt-in switch / "Sync" for admins, links to Settings); without a query "What Knowledge search covers" and the limits |
| `/knowledge/memory` | `MemoryPage`: "My memory" with the "Only you" chip, composer, search and hairline rows (remember / recall / edit / forget) |
| `/knowledge/rules` | `RulesPage`: a project picker in the top bar (`TopBarSlot`, on phones under the title; local to the page, it does not change the current project), project rules, org guidelines on/off per project, preview of what agents get. Both sections have "Marketplace" and "New" (PLQ-634): for the project, "Marketplace" (`MarketplaceRulesDialog`) adds a project-scope copy of a catalog guideline (tags `marketplace`, `marketplace:<slug>`; editable, not updated by the marketplace); for the org it opens the marketplace guideline tab |
| `/knowledge/mcp` | `McpPage`: two columns of boxes: personal tokens (core `/api/me/tokens`) + Claude Code config snippets; tool list and your tokens |

Memory, Rules, MCP and Code share `KnowledgeTabPage` (`TabPage.tsx`, design v2, D113): the page title and one line inside a centred column (760 / 860 / 1040 / 1060 px), the section's pill tabs only on phones.

- Settings panel **Settings → Connections → Knowledge search** (`SemanticSettingsPanel`): model status, index progress,
  last error; admins switch semantic search for the org and rebuild the index.
- `semantic.tsx`: mode labels, `MatchBadges`, `SearchModeNote` (tested in `semantic-ui.test.tsx`).
- `KnowledgeRealtime` (module `Background`) invalidates `['knowledge', …]` queries on
  `knowledge.doc.changed`, `knowledge.memory.changed`, `knowledge.rules.changed`; applies
  `knowledge.embeddings.status` to the semantic status query.
- Pure helpers with tests: `diff.ts` (LCS line diff, collapse, snippet highlight, tags), `labels.ts`.
- Internal markdown links (`/knowledge/doc/<id>`) are routed in-app (`useInternalLinkHandler`).
- `code.tsx`: code index labels, `CoverageList` (what Knowledge search covers: docs, code per project, not chat, plus an info row that local device changes are not indexed; also shown in Settings → Knowledge search), `CodeLines`, `CodeHitRow` (tested in `code-ui.test.tsx`). Document search shows the top code hits under "In code" (or a note that connected code is not searched).
- `KnowledgeRealtime` applies `knowledge.code.status` to the code overview query.
