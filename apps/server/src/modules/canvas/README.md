# canvas: the channel document (PLAN §15.1 p.11)

One markdown document per channel (public or private, not DMs) with version history, restore,
save conflict detection, live updates, agent tools and publishing to knowledge.
Optional module (D86, PLQ-640): while an admin has it off in the org, `/api/canvas` answers 404
`module_off`, runs get no canvas tools, the MCP canvas tools are not listed and refuse, and a channel
template skips its starting document. Documents are kept; turning it on restores them. The
org-level preview flag `channel-canvas` no longer gates the server: migration
`893_canvas_module_from_preview_flag.sql` turned the module off once for an org that had the flag
off and removed the flag rows. The per-person preview toggle still only decides whether the web
shows the document (until the web retires it). Publishing refuses with `module_off` (`knowledge`)
while the knowledge module is off.

## Model

- `canvas_documents`: one row per channel (created lazily on the first read), `revision`
  0 = empty, every successful save +1. `published_doc_id` = the knowledge document of the last publication.
- `canvas_revisions`: immutable versions (body, title, author, `restored_from`). We keep the last
  500 versions per document.
- Migrations: numbers 890–899 (`890_canvas_init.sql`).

## Saving and conflicts

Every save passes `expectedRevision`: the version the edit started from. The server locks the row
(`SELECT … FOR UPDATE`); a different version = a conflict: HTTP 409 `canvas_conflict` with
`details: CanvasConflictDetails` (`expectedRevision`, `current`). A save without changes creates no version.
`append` (appending at the end, or at the end of the section with a given heading) needs no version: it is atomic.
Restore = saving the content of an old version as a new one (`restoredFrom`). Limit 256 KB (413
`canvas_too_large`). Every save emits `canvas.updated` (channel members + the topic
`channel:<id>` for public channels) and goes to the audit log (`canvas.update|append|restore|publish`).

## REST (`/api/canvas`, organization member; access as for the channel in chat)

| method and path | body / query | response |
|---|---|---|
| `GET /channels/:channelId` | | `{ canvas, canWrite }` |
| `PUT /channels/:channelId` | `{ body, title?, expectedRevision }` | `{ canvas }` · 409 `canvas_conflict` |
| `POST /channels/:channelId/append` | `{ text, section? }` | `{ canvas }` |
| `GET /channels/:channelId/revisions` | `?before&limit` | `{ revisions: CanvasRevisionSummary[] }` |
| `GET /channels/:channelId/revisions/:revision` | | `{ revision }` |
| `POST /channels/:channelId/restore` | `{ revision, expectedRevision }` | `{ canvas }` · 409 |
| `POST /channels/:channelId/publish` | `{ scope?: org\|project, title? }` | `{ canvas, doc }`: "Publish to knowledge" |

Publishing creates a note in knowledge (scope: the channel's project, otherwise the organization; tags `canvas`,
`kanał-<name>`), and later publications update the same document (a new version in knowledge).

## The `canvas` service (`CanvasService` + extensions in `types.ts`)

`get`, `set` (from the contract), `append`, `restore`, `listRevisions`, `getRevision`, `agentTools`.
Channel templates (marketplace) save the starter document through `set(…, expectedRevision: 0)`.

## Agent tools

`services.canvas.agentTools({ orgId, agentId, actingUserId, channelId })` returns `canvas_get`,
`canvas_set` (with `expectedRevision`; a conflict = a result with an error and the current content) and `canvas_append`
(`section` optional). Access = the access of the person on whose behalf the agent acts; saves are
signed by the agent. The agents module adds them to the run's tool set (see `agents/runner.ts`,
`#buildRunTools`).
