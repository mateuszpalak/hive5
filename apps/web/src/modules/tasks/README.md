# Web module: `tasks`

Kanban board (`/tasks`, `/tasks/$taskId` opens the task drawer), owned by the tasks module agent.

- `TasksPage.tsx` (lazy): the board of the top bar's project (D36, PLQ-460: no project picker of its own;
  "All projects" shows `PickProjectState`; a deep link to a task selects its project in the top bar),
  board switcher, filters (assignee / label / source / text), Linear sync indicator, board + drawer, dialogs.
- `views.ts`: the section panel views (`NavItem.useViews`, D113): All tasks, My tasks, Assigned to agents,
  From conversations and one row per external source with tasks (Linear, Sentry, GitHub). They are URL
  search params (`?view=`, `?source=`) that the board, the drawer deep link and the Source filter share.
- `Sidebar.tsx`: the section panel block `BoardsSection` ("Boards · project") lists the boards of the top
  bar's project and "All boards"; it shares the remembered board (`view.ts`, `UserSettings.tasks.lastBoard`)
  with the page. On phones the page shows the board switcher instead.
- `Board.tsx`: `@dnd-kit` multi-column sortable board (mouse + touch sensors; "Move to" menu on every card
  for keyboard/touch users), optimistic moves (`logic.ts`).
- `TaskDrawer.tsx`: the task drawer (design v2 inspector on `panel`, 360-400 px beside the board from `lg`,
  a sheet over it below; D113 point 4, in part superseding D61): editable properties, description
  (Markdown), "Assign to an agent" / "Run workflow" / hand-off, then the sections in `drawer-sections.tsx`
  (agent runs, context: conversation transcript and links, the `task.panel` slot, activity) and
  `Comments.tsx`. `/tasks/$taskId` is the deep link and keeps the view params.
- `TasksToolbar.tsx`: the board header (board name, project, Linear sync, "…" with Boards… and Columns…,
  New task) and the filter bar.
- `dialogs.tsx`: create task, columns editor, assign agent, run workflow.
- `api.ts`: TanStack Query hooks (`['tasks', …]` keys) and WS invalidation (`useTasksRealtime`).
- `types.ts`: wire types + `HiveEventMap` augmentation for the `task.*` events added by the server module.

Workflow run links point to `/workflows/runs/<runId>`; chat links to `/chat/<channelId>?message=<id>`.
