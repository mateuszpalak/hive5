# Web module: `tasks`

Kanban board (`/tasks`, `/tasks/$taskId` opens the task drawer), owned by the tasks module agent.

- `TasksPage.tsx` (lazy): the board of the top bar's project (D36, PLQ-460: no project picker of its own;
  „Wszystkie projekty” shows `PickProjectState`; a deep link to a task selects its project in the top bar),
  board switcher, filters (assignee / label / source / text), Linear sync indicator, board + drawer, dialogs.
- `Sidebar.tsx`: the section sidebar `BoardsSection` lists the boards of the top bar's project and
  „Wszystkie tablice”; it shares the remembered board (`view.ts`, `UserSettings.tasks.lastBoard`) with the page.
- `Board.tsx` — `@dnd-kit` multi-column sortable board (mouse + touch sensors; "Przenieś do" menu on every card
  for keyboard/touch users), optimistic moves (`logic.ts`).
- `TaskDrawer.tsx` — editable properties, description (Markdown), conversation transcript, agent runs, links,
  comments and activity; "Przypisz agentowi" / "Uruchom workflow".
- `dialogs.tsx` — create task, columns editor, assign agent, run workflow.
- `api.ts` — TanStack Query hooks (`['tasks', …]` keys) and WS invalidation (`useTasksRealtime`).
- `types.ts` — wire types + `HiveEventMap` augmentation for the `task.*` events added by the server module.

Workflow run links point to `/workflows/runs/<runId>`; chat links to `/chat/<channelId>?message=<id>`.
