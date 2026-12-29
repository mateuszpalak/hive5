# Web module: `tasks`

Kanban board (`/tasks`, `/tasks/$taskId` opens the task drawer), owned by the tasks module agent.

- `TasksPage.tsx` (lazy): the board of the top bar's project (D36, PLQ-460: no project picker of its own;
  "All projects" shows `PickProjectState`; a deep link to a task selects its project in the top bar),
  board switcher, text search and a folded filter (assignee / label / source), board + drawer, dialogs.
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
  (Markdown), "Assign to an agent" with "Run workflow" and hand-off in the "…" menu beside it, the `task.top` slot under the title, then the
  sections in `drawer-sections.tsx` (agent runs, context: conversation transcript and links, the
  `task.panel` slot, activity, who created the task) and `Comments.tsx`. Empty labels and an empty due
  date are the quiet actions "Add label" / "Add due date" until they are used. `/tasks/$taskId` is the deep link and keeps the view params.
- `TasksToolbar.tsx`: the board header (board name, the project only where the section panel does not show
  it, "…" with Linear sync, Boards… and Columns…, New task) and the filter bar: one "Filter" button with a
  count opens the selects, active filters are removable chips in the toolbar's second row.
- `TaskCard.tsx`: key, assignee and title; a priority only when it is urgent or high, a conversation or a
  workflow run as an icon, an agent that works or waits for a person as words, then the `task.card` slot (stage chip, D192).
  The `task.card.edge` slot (stage bar, D207) lies over the bottom edge, adds no height and is left out in a done column.
- `dialogs.tsx`: create task, columns editor, assign agent, run workflow.
- `api.ts`: TanStack Query hooks (`['tasks', …]` keys) and WS invalidation (`useTasksRealtime`).
- `types.ts`: wire types + `HiveEventMap` augmentation for the `task.*` events added by the server module.

Workflow run links point to `/workflows/runs/<runId>`; chat links to `/chat/<channelId>?message=<id>`.
