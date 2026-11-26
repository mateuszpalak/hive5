# Web module: `tasks`

Kanban board (`/tasks`, `/tasks/$taskId` opens the task drawer), owned by the tasks module agent.

- `TasksPage.tsx` (lazy) — project picker, filters (assignee / label / source / text), Linear sync indicator,
  board + drawer, dialogs.
- `Board.tsx` — `@dnd-kit` multi-column sortable board (mouse + touch sensors; "Przenieś do" menu on every card
  for keyboard/touch users), optimistic moves (`logic.ts`).
- `TaskDrawer.tsx` — editable properties, description (Markdown), conversation transcript, agent runs, links,
  comments and activity; "Przypisz agentowi" / "Uruchom workflow".
- `dialogs.tsx` — create task, columns editor, assign agent, run workflow.
- `api.ts` — TanStack Query hooks (`['tasks', …]` keys) and WS invalidation (`useTasksRealtime`).
- `types.ts` — wire types + `HiveEventMap` augmentation for the `task.*` events added by the server module.

Workflow run links point to `/workflows/runs/<runId>`; chat links to `/chat/<channelId>?message=<id>`.
