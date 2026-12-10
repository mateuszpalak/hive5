# Proposal: the project model (project, team boards, many repositories)

Status: accepted by the owner on 2026-11-29 as D36 (variant A)

> **Status:** a proposal for the owner's decision (PLQ-449). Nothing here is a decision yet: once a
> variant is chosen there will be a `Dn` entry in `docs/decisions.md` and separate implementation tasks.
> The document was originally written in Polish for the owner; table, file and field names are as in the code.

## 1. Problem

The owner's words: "tasks also have a project picker. Overall we need to think about how best to
solve this and what a project should be. There will be cases where 1 project is 1 repository, but
I also have a big project with many boards, every team has its own board, and within
one project we also have more repositories, because we have a microservice architecture."

Two real cases the model must handle without pretending:

1. **Small project**: one product, one repository, one board. Works today.
2. **Big project (microservices)**: one product, several teams, **every team has its own
   board**, and the project has **many repositories** (e.g. `gateway`, `payments`, `orders`,
   `web`). Today this cannot be expressed: project = exactly one repository and exactly one
   board.

On top of that there is the UI question: the context (organization / project) is picked in the top bar, and a few
screens (Dashboard, the "Ask an agent" composer, Tasks) repeat their own project picker. Other
tasks remove the duplicates; this document says **what** the top bar should pick after the model changes.

## 2. How "project" works today (inventory)

### 2.1 Data

| place | what it holds | cardinality today |
|---|---|---|
| `projects` (core, `001_core_init.sql`) | `name`, `slug`, `description`, `settings jsonb`, `archived_at` | org → N projects |
| `projects.settings` (`ProjectSettings`, `packages/contracts/src/projects.ts`) | `githubRepo`, `defaultBranch`, `linearTeamId`, `linearProjectId`, `sentryProject`; not described in the type but read: `repoPath`, `repoUrl` | **1 repository, 1 Linear team, 1 Linear project, 1 Sentry project** per project |
| `task_columns`, `task_counters`, `tasks` (tasks, `400_tasks_init.sql`) | kanban columns, number counter, tasks; index `tasks_board_idx (project_id, status, position)` | **1 board = 1 project** (columns and numbering per project) |
| `chat_channels.project_id` | a channel can belong to a project (`ON DELETE SET NULL`) | channel → 0..1 project |
| `workflows.project_id`, `workflow_runs.project_id`, `workflow_gate_rules.project_id` | workflows and gate rules per org / project | 0..1 project |
| `automations.project_id` | automation pinned to a project | 0..1 project |
| `agent_permission_rules.project_id` (D25) | "Always allow" for an agent in a project or for all agents of a project | scope = project |
| `agent_stop_rules.project_id` (D33) | custom stop rules org / project | scope = project |
| `agent_autonomy_levels.scope = 'project'` (D32) | cascade org → **project** → agent → channel → automation → run | scope = project |
| `agent_result_reviews.project_id` (D28) | review of result versions in the task worktree | 0..1 project |
| `knowledge_docs.scope_kind = 'project'`, `knowledge_project_settings` | project documents and rules, disabled org rules | scope = project |
| `knowledge_code_repos` (`702_knowledge_code.sql`) | code index: **primary key = `project_id`** | **1 indexed repo per project** |
| `UserSettings.currentProjectId`, `UserSettings.dashboard.projectId` | current project in the top bar; a separate Dashboard project filter | per person |
| Hive5 Core `runner.json` → `projects: { <projectId>: "/abs/repo" }` (`docs/HIVE5-CORE.md` §run.start) | project → local path mapping on the device | **1 path per project** |
| Integrations → GitHub → "Project repositories" (`settings.repos[] {projectId, repo}`) | explicit project → GitHub repo mapping; wins over `githubRepo` | 1 repo per project |
| Linear (`plugins/linear`, `tasks/linear-bridge.ts`) | `projectMapping` "Linear project/team => Hive5 slug", then `linearProjectId`, then `linearTeamId`, then "the only project in the org" | many issues → 1 project, no notion of a board |

Note: projects **have no members**. The recipients of `{ project }` events are all members of the
organization (`docs/ARCHITECTURE.md`, audience).

### 2.2 Agent execution (repository and worktree)

- `apps/server/src/modules/agents/workspace.ts`: `repoSource(project)` picks **one** source:
  `repoPath` → `repoUrl` → `githubRepo` → the repo from Integrations → GitHub. The base repo is cloned to
  `<HIVE_DATA_DIR>/repos/<projectId>`, the task worktree is `workspaces/<taskId>` on the branch
  `hive/task-<n>`.
- `runner.ts`: a worktree is created only for a run with `context.taskId` (task → `task.projectId` →
  project repo). Without a task the agent works in a scratch directory.
- Run on a device: `RunnerJob.project {id, name, slug, githubRepo, defaultBranch}`; the daemon looks up
  `projects[job.project.id]`, otherwise `run.rejected {no_project_mapping}`.
- System prompt (`agents/prompt.ts`): "Project: **X** (repository owner/repo)", one repo.
- Agent knowledge scope (`agents.knowledgeScope`): org or one project.
- GitHub/Sentry webhooks map `repo` / `sentryProject` from the payload to a project
  (`automations/integrations.ts`, `CORE_PROJECT_KEYS`).

### 2.3 UI

- **Top bar / side panel** (`apps/web/src/app/Sidebar.tsx`): organization and
  project switcher with an "All projects" option; the same in the command palette (`palette-data.ts`). Saved to
  `UserSettings.currentProjectId` through `useSession().setProject`.
- **Screens with their own project picker**: two kinds worth telling apart:
  - *view filter* (repeats the context, to be removed): Dashboard (`DashboardPage.tsx`, a separate
    `dashboard.projectId`), the "Ask an agent" composer (`AskAgentWidget.tsx`), the Tasks header
    (`TasksPage.tsx`: a select that calls `setProject` anyway), the project list in the Tasks panel
    (`tasks/Sidebar.tsx`), Inbox (`InboxView`, "project" filter);
  - *entity assignment* (rightly a separate field, filled from the context): new channel / channel
    settings, "Create task from message", "Save to knowledge", new workflow and run start,
    gate rules, automation editor, agent knowledge scope, approval / stop rules /
    autonomy, path mapping on the device (`runners/ThisDevice.tsx`).
- **Project editing** (`EditProjectDialog.tsx`): one "GitHub repository" field, branch, Linear team and
  project ID, Sentry project.

**Conclusion:** today a "project" is at the same time (a) a product/permission unit, (b) a kanban
board and (c) a repository. In case 1 these three things coincide; in case 2 they have to be
separated.

## 3. Variants

### Variant A: Project → Boards (teams) → Repositories (one hierarchy)

The project stays the product unit. It gets two new collections:

- **Boards** (`task_boards`): a project has ≥ 1 board; each has its own columns, an optional
  team (people), an optional link to a Linear team and **default repositories**.
- **Project repositories** (`project_repos`): a project has 0..N repos; each has a short name
  (`payments`), a source (GitHub / URL / path), a default branch, a **role** (`service`, `frontend`,
  `library`, `infra`, `docs`…) and a "what it is responsible for" description (used when the agent picks a repo).

A task belongs to a project **and** one board, and optionally points to a repo (one in v1, several
later).

```mermaid
graph TD
  Org[Organization] --> P1["Project Shop (small)"]
  Org --> P2["Project Platform (microservices)"]
  P1 --> B1["Board Main"]
  P1 --> R1[(repo: shop)]
  B1 -. default repo .-> R1
  P2 --> BA["Board Payments team"]
  P2 --> BB["Board Orders team"]
  P2 --> BC["Board Frontend"]
  P2 --> RA[(payments · service)]
  P2 --> RB[(orders · service)]
  P2 --> RC[(gateway · service)]
  P2 --> RD[(web · frontend)]
  BA -. default .-> RA
  BB -. default .-> RB
  BB -. default .-> RC
  BC -. default .-> RD
  T[Task PLAT-42] --> BB
  T -. repo .-> RB
```

ASCII (the same):

```
Organization
├── Project "Shop"             (small: 1 board, 1 repo; the UI does not show the hierarchy)
│   ├── Board "Main"      ──► default repo: shop
│   └── Repo: shop
└── Project "Platform"         (big)
    ├── Boards: "Payments" ──► payments
    │           "Orders"   ──► orders, gateway
    │           "Frontend" ──► web
    ├── Repo: payments, orders, gateway (service) · web (frontend) · shared-libs (library)
    └── Rules, approval rules, autonomy, stop rules, knowledge, Linear: at the project level
```

- **Case 1 (small):** the project has one "Main" board and one repo, created automatically.
  The board picker and the repo list do not show while there is one of each; today's UX unchanged.
- **Case 2 (big):** one "Platform" project, a board per team, all repositories in
  one place; knowledge, rules and policies shared by the whole platform.
- **Pros:** matches how the owner describes reality; one scope level for
  rules/autonomy/knowledge (project), no new cascades; cross-cutting tasks (a change in `orders` and
  `gateway`) fit in one project; mapping to Linear is natural (Linear team ↔
  board); today's data migrates 1:1 (project → project + 1 board + 0..1 repo).
- **Cons:** the largest scope of work (tasks, agents/workspace, knowledge/code, automations,
  runner protocol, UI); the agent's repo choice has to be solved (§5); columns move from the
  project to the board.

### Variant B: Project = repository, with a "Program" (group of projects) above it

We keep "1 project = 1 repo = 1 board" and add a level above: a **Program** (or "Space"),
which groups projects. A big project is a program with N projects (one per microservice).

- **Case 1:** unchanged (the program is optional).
- **Case 2:** a "Platform" program with the projects `payments`, `orders`, `gateway`, `web`.
  **Team boards do not fit**: the "Orders" team works in `orders` and `gateway`, so its
  board would have to be a view joining two projects (two sets of columns, two numberings), or
  artificial "board without a repo" projects would have to be created.
- **Pros:** the fewest changes in agents (the repo still follows from the project, worktrees unchanged); simple
  migration of today's data.
- **Cons:** the "repo = project" model stays, and that is exactly what does not fit teams; rules,
  approval rules, autonomy, stop rules, knowledge and Linear would have to be duplicated in every project or
  a new "program" cascade level added (a change to D25/D32/D33); a cross-cutting task has no home;
  the top bar has to pick a program **or** a project.

### Variant C: Flat project + areas/labels

The project gets a list of repositories and a list of **areas** (tags, e.g. "Payments", "Orders");
there stays one board, and a "team board" is a saved filter (area / team) on the shared board.

- **Case 1:** unchanged.
- **Case 2:** one project, one board with the filters "Payments / Orders / Frontend";
  an area can point to a default repo.
- **Pros:** the cheapest; no new "board" entity; numbering and columns unchanged.
- **Cons:** teams have **shared columns** (a team cannot set up its own process, e.g. "QA" only
  for itself); a filter is not ownership: it is easy to get a task with no area or with two; syncing with
  several Linear teams, each with its own states, becomes unreadable; it is hard to move
  to real boards later without a second migration.

### Comparison

| criterion | A: hierarchy | B: program above repo | C: areas |
|---|---|---|---|
| case 1 with no UX change | yes (hidden hierarchy) | yes | yes |
| a board per team with its own columns | **yes** | partly (joined view) | no (shared columns) |
| many repos in a project | **yes** | no (repo = project) | yes |
| cross-cutting task (2 repos) | yes (v2: several repos) | has no home | yes |
| rules / policies / autonomy without a new level | **yes** | no ("program" level) | yes |
| mapping to Linear (teams) | natural | medium | weak |
| implementation cost | large, but can be staged | medium | small |
| data migration | 1:1 | 1:1 | 1:1 |

## 4. What the top bar picks and what happens to the pickers on screens

Recommendation (for variant A; analogous for B/C):

- **The top bar picks only the organization and the project** (plus "All projects"). The board does not
  go into the top bar: it is a local choice of the Tasks screen, and in a small project it does not exist at all.
  Too many levels in the bar make switching harder, and the rest of the app (chat, knowledge, agents,
  rules) is not split into boards.
- **Tasks:** the header shows a **board** switcher for the current project (tabs when ≤ 4,
  otherwise a select) with an "All boards" option (combined view / list) and remembers the last board per
  person and project (`UserSettings.tasks.lastBoard[projectId]`). The project select in the header and the
  project list in the Tasks panel go away (other tasks already do this).
- **Dashboard, "Ask an agent", Inbox:** filter by the project from the top bar; they have no select
  of their own. Optionally in the future a "My boards" filter on the Dashboard (tasks from the boards where
  I am on the team): a content filter, not a second context.
- **Assignment forms** (new channel, task from message, workflow, automation, rules,
  knowledge scope) **stay**, but start with the value from the top bar. The task from a message
  gets a "Board" field (default: the board assigned to the channel → the last board → the first one).
- `UserSettings.dashboard.projectId` becomes unnecessary (settings migration: ignore / remove).

## 5. Repository choice by the agent (repo routing)

When a project has several repositories, the run has to know in which repo to create the worktree. Rule:
**never guess silently**; order of resolution:

1. **Explicitly in the run**: `context.repoId` (e.g. "Assign task" with a selected repo, a chat command,
   a workflow step with a "repository" field).
2. **The task's repo**: `tasks.repo_id` (set by a person or on import from Linear by
   label / component).
3. **The board's default repo**: when the board has exactly one.
4. **The project's only repo**: case 1.
5. **Ambiguous**: the run does not start blindly. Two options for the owner to decide:
   - (a) start in a scratch directory, read-only towards the repo, and the agent asks for a choice through
     `request_decision` (D30) with a list of candidates (the board's default repo, repos whose description matches
     the content); the person chooses, the run creates the worktree and carries on;
   - (b) the UI requires a repo choice before the start ("Assign task" shows the field when there is more than one candidate).
   Recommendation: (b) in the UI, (a) for starts without a UI (automations, channel, agent ↔ agent).

In addition the agent gets a **map of the project's repositories** in the prompt (name, role, "what it is
responsible for" description, branch) and, read-only, can search the code index of all of the project's repos
(`search_code` with a `repo` parameter) to justify its proposal. The map is data, not a permission.

**Cross-cutting tasks** (a change in several repos): v1: one repo per task, and a cross-cutting change
is split into subtasks (one per repo, on the same or different boards). v2: a task with several
repos gets a directory `workspaces/<taskId>/<repoSlug>/` with a worktree in each, a separate version review
(D28) and a separate PR per repo. v2 only if the owner needs it.

**Devices:** the mapping in Hive5 Core changes from `projects: {projectId: path}` to
`repos: {repoId: path}` (with a fallback: the old project key = its only/first repo, until it is
retired). Needs a protocol change in three places at once (`AGENTS.md` §3) and a new capability.

## 6. Where the scopes hang

| scope | today | in variant A |
|---|---|---|
| project rules / knowledge (`knowledge_docs`, `knowledge_project_settings`) | project | **project** (unchanged); optionally a document pinned to a repo (`repo_id`) as a context hint |
| "Always allow" (D25) | agent in a project / all agents of a project | **project** (unchanged); file rules (`dir/**`) are evaluated against the worktree, so in practice they concern the repo they were created in; worth storing the file rule's `repo_id`, so that `src/**` from `web` does not work in `payments` |
| autonomy (D32) | org → project → agent → channel → automation → run | **no new level** in v1; a possible "repo" level only once the owner sees the need (e.g. Auto in `web`, Ask in `payments`) |
| stop rules (D33) | org / project | **project** (unchanged) |
| workflow gate rules | org / project / workflow | project (unchanged) |
| code index | 1 repo per project (PK `project_id`) | **per repo** (`knowledge_code_repos` keyed by `repo_id`), opt-in per repo |
| Linear | org-wide plugin; issue → project mapping | **Linear team → board**, Linear project → Hive5 project (or board); component/label → repo (optional) |
| GitHub / Sentry webhooks | repo → project | repo → **project repo** (→ project); `sentryProject` per repo |
| chat channels | 0..1 project | 0..1 project + optionally a default board (e.g. `#team-payments` → board "Payments") |
| permissions / visibility | all org members | unchanged in v1; a board's team is for now "who is on the team" (filters, notifications), not an access barrier, unless the owner decides otherwise |

## 7. Migration from today's data (variant A)

Every step idempotent, new migration files (applied ones are never edited, `AGENTS.md` §4):

1. **Core** (`0xx_core_project_repos.sql`): table `project_repos (id, org_id, project_id, slug,
   name, role, description, source_kind, source, default_branch, sentry_project, position,
   created_at, archived_at)`. For every project with `repoPath` / `repoUrl` / `githubRepo` (or with a
   mapping in Integrations → GitHub): one row, `slug` = the project's slug. The fields in
   `projects.settings` stay readable (backwards compatibility), but the UI already writes to `project_repos`.
   Core, because agents, knowledge, automations and tasks read repos (FKs only to lower modules).
2. **Tasks** (`4xx_tasks_boards.sql`): `task_boards (id, org_id, project_id, name, slug, position,
   linear_team_id, default_repo_ids uuid[], …)`; one "Main" board for every project;
   `task_columns.board_id` + `tasks.board_id` filled with that board; `tasks.repo_id` (plain uuid
   or an FK to core) empty. **Numbering stays per project** (`task_counters` unchanged), so
   existing task keys do not change.
3. **Knowledge** (`7xx_knowledge_code_per_repo.sql`): `knowledge_code_repos` moves to the key
   `repo_id` (new table + moving the existing project's row to its only repo, or
   adding a column and changing the PK: to be settled in the task).
4. **Agents**: `WorkspaceManager.repoFor(repo)` instead of `repoFor(project)`; the clone in
   `<HIVE_DATA_DIR>/repos/<repoId>` (the existing directory `repos/<projectId>` moved / used for the
   first repo); `agent_permission_rules.repo_id` (nullable) for file rules.
5. **Hive5 Core**: `repos` in `runner.json` + fallback from `projects`.
6. **Linear**: `projectMapping` extended with a board ("ENG => platform/orders"); without a
   mapping: the project's default board (today's behavior).

After the migration case 1 looks and works as it does today.

## 8. Recommendation

**Variant A, rolled out in stages**, with a hidden hierarchy for small projects:

- project = product / unit of rules, knowledge and policies (as today);
- board = a team's process (own columns, team, Linear team), ≥ 1 per project;
- repository = the agent's place of work, 0..N per project, with a role and a description;
- the top bar picks the **project**, the Tasks screen picks the **board**;
- the agent picks the repo explicitly (run → task → board → the only repo), and when it is ambiguous
  it asks a person instead of guessing;
- policies, autonomy, stop rules and knowledge stay at the project level; the only new scope in v1 is
  `repo_id` on file "Always allow" rules.

Why not B: it cements "repo = project", which is exactly the assumption that does not fit
teams, and it needs a new level in the D25/D32/D33 cascades. Why not C: cheaper to start with, but
teams do not get their own process, and moving to real boards later is a second migration.

## 9. Implementation tasks (after the decision)

The order matters; 1–3 already deliver value for case 2.

1. **Decision `Dn`** in `docs/decisions.md`: the project / board / repo model, what the top bar picks,
   the repo routing rules.
2. **Project repositories (core + UI)**: `project_repos`, `IdentityService.listProjectRepos`,
   contracts (`ProjectRepo`), migration from `projects.settings`; Settings → Project → "Repositories"
   (list, role, description, branch); Integrations → GitHub maps a repo, not a project.
3. **Boards (tasks)**: `task_boards`, `board_id` in columns and tasks, REST
   `/projects/:id/boards`, a board switcher in Tasks, "All boards", a "Board" field when
   creating a task, remembering the last board; events with `boardId`.
4. **Repo in the task and repo routing (agents)**: `tasks.repo_id`, `context.repoId`, the order of
   resolution, `WorkspaceManager` per repo, the repo map in the prompt, a "Repository" field in "Assign
   task", a choice request (`request_decision`) for starts without a UI.
5. **Code index per repo (knowledge)**: key `repo_id`, opt-in per repo, `search_code`/`read_code`
   with a `repo` parameter, Knowledge → Code with a repo list.
6. **Hive5 Core: repo → path mapping** (protocol in three places, capability, fallback from
   `projects`), device UI: a path per repo.
7. **Linear: team → board** (mapping, states per board, status push), optionally
   component/label → repo.
8. **GitHub/Sentry webhooks and CI checks per repo** (`automations`): `repo` from the payload → project
   repo; gate rules with CI checks point to a repo.
9. **File rules per repo**: `agent_permission_rules.repo_id`, matching only in the worktree of
   that repo; a view in Settings › Approval rules.
10. **Channels ↔ boards**: an optional default board of a channel (a task from a message goes to the
    team's board).
11. **Context cleanup**: removing `UserSettings.dashboard.projectId`, the last local
    filter selects (partly already in progress in other tasks).
12. *(v2, only on request)* **Multi-repo tasks**: several worktrees per task, review and PR per
    repo.

## 10. Questions for the owner

1. Is "project" = product (e.g. the whole microservice platform), and "board" = team? Are there
   boards that are not a team (e.g. "Bugs", "Release")?
2. Is a board's team just a label (filters, notifications), or does it also **limit visibility**
   (other organization members do not see the board)? Today projects have no members.
3. Task numbering: per project (`PLAT-42` regardless of the board: the proposal) or per board
   (`PAY-12`, `ORD-7`)?
4. A cross-cutting task in several repos: are subtasks with one repo each enough (v1), or is
   one task with several worktrees and several PRs needed?
5. When the repo is ambiguous: the UI requires a choice before the start + the agent asks for starts without a UI
   (the proposal), or does the agent always ask?
6. Should the top bar pick only the project (the proposal), or project + board?
7. Linear: Linear team = Hive5 board, and Linear project = Hive5 project? Is it ever
   the other way round for you (one Linear team serves several projects)?
8. Is a separate autonomy / policy level per repo (e.g. `payments` always Ask) needed already in v1,
   or is project + `repo_id` on file rules enough?
9. Code index: index all of the project's repos, or opt-in per repo (the proposal)?
10. Should team channels have a default board (a task from a message in `#team-payments`
    goes to the "Payments" board)?
