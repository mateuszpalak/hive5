# Server module: `integrations-linear`

Linear issues as Hive5 tasks (D36, D97): pull, webhooks, comments and the status pushed back to Linear. An optional
module (D86): an org admin or owner switches it off in Settings → Features; no row in `org_modules` means on, so
every org keeps the sync it had. While it is off in an org, the routes below answer 404 `module_off`, the webhook
answers 404 `module_off`, `integration.event` deliveries and Hive5 status changes are ignored and the scheduler
skips the org. Tasks, boards and the Linear settings stay as they are.

It knows the tasks module only through the `tasks` service, the `taskSync` port (`packages/contracts/src/services/task-sync.ts`)
and the events `task.updated` (with `origin`) and `integration.event`. It has no tables and no migrations; its state
is the `linear` plugin's `plugin_kv` (watermark and last sync).

## Files

| file | what |
|---|---|
| `index.ts` | manifest (`optional: true`, `requires: ['tasks']`, settings), bus listeners, scheduler |
| `settings.ts` | `HIVE_TASKS_LINEAR_SCHEDULER=0` disables the periodic pull (the name predates the module) |
| `routes.ts` | `GET /api/tasks/linear/status` (member), `POST /api/tasks/linear/sync` (admin), `GET /api/tasks/linear/projects` (admin; the Linear projects to choose from, or why they cannot be listed), `POST /api/plugins/linear/webhook?org=<orgId>` (no session; Linear signature verified before anything else is said: not installed, not configured, no secret and a bad signature are the same 401; a repeated delivery is ignored). The paths are unchanged so older clients keep working |
| `bridge.ts` | the sync through the `linear` app plugin's `taskSync` extension |
| `stored-json.ts` | D96: zod decoding of the stored `tasks.context.linear` with a logged safe fallback |
| `routing.ts` | PLQ-456 (D36): pure routing of a Linear issue to a project and board, and of label references to a repository |

## Events

Emits `task.linear.synced` (audience `{ org }`). Listens to `integration.event` (Linear webhooks delivered to the
marketplace endpoint `/webhooks/linear/<orgId>`) and `task.updated` (pushes the status when `origin` is `hive`).

## Sync


The `linear` app plugin (`plugins/linear/<ver>`) exposes a `taskSync` extension (`version: 1`). Installation and
decrypted settings come from the marketplace service (`getInstalledItem` + `getAppSettings`).
- Pull: every minute the scheduler checks orgs whose `syncIntervalMinutes` elapsed (watermark in `plugin_kv`).
- D36 (PLQ-456): a Linear team = a Hive5 board (`task_boards.linear_team`, a team key such as `ENG` or the team id,
  set in Tasks → Boards; unique inside a project, the same team may link boards of several projects), a Linear
  project = a Hive5 project. Where a new issue lands (`routeIssue` in `routing.ts`):
  1. the plugin's `projectMapping`, in the order Linear project, label (`etykieta:Nazwa` / `label:Nazwa`),
     team; the target is `slug` or `slug/board` (board slug, id or name);
  2. a project that chose the issue's Linear project (`linearProjectIds`, `none` = without a project, D234), then one
     that names it in the older `linearProjectId`;
  3. the boards linked to the issue's team, when they all belong to one project;
  4. a project whose settings name the team (`linearTeamId`, before D36), only while no board links the team;
  5. the `*` mapping and `defaultProject`;
  6. the org's only project.
  A team linked in several projects with nothing else deciding is skipped, never guessed. Inside the chosen project
  the task goes to the named board, else the board of its team, else the default board. A plugin that sends
  only one reference list gets `*` and `defaultProject` split off using the settings.
- D234 (PLQ-989): a project with `linearProjectIds` takes no other issue, whichever rule above would send it there.
  Tasks of a project that is not chosen get `tasks.source_hidden`; they are not deleted. The last applied choices are in
  `plugin_kv` (`tasks.projectChoices`); a sync that finds a difference sets the hidden flags and pulls the whole
  first-sync period again. `project.updated` starts such a sync.
- When an issue moves to another Linear team, its task moves to that team's board in the same project (a
  `board_changed` activity); with no such board it stays. A task never moves to another project.
- Repository (plugin `repoMapping`, "label => repository"): fills an empty `repoId` when the issue's labels
  name exactly one repository of the project (slug, id, name or GitHub owner/name); a repository a person set is
  never replaced, and several candidates leave it empty so the agent asks (D36).
- Status: Linear state → a column of the task's board (`backlog/todo/in_progress/in_review/done`, custom columns
  matched by name). Hive5 status changes are pushed back (`pushStatus`) with the column name of the task's board, to
  the workflow states of the issue's own team; moving a task to another board does not move the issue to another
  Linear team. A pull only changes the Hive5 status when the Linear state changed (or the task changed boards), so
  Hive-only columns are not reverted.
- Linear comments are mirrored as system comments; deleted Linear issues are marked (`context.linear.removed`);
  tasks deleted in Hive5 are tombstoned and never re-imported.
- `HIVE_TASKS_LINEAR_SCHEDULER=0` disables the periodic pull.

