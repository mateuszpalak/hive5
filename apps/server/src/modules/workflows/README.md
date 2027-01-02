# Server module: `workflows`

**Owner:** the `workflows` module agent. Work only inside `apps/server/src/modules/workflows/` (and
`apps/web/src/modules/workflows/` for the UI). Shared files are read-only. See `docs/ARCHITECTURE.md`.

Workflows with approval gates (PLAN §8): versioned graph definitions, a durable engine (state in
Postgres, resumed after restart), nodes `start | end | agent | approval | condition | action | human_task | decision`,
`{{variable}}` templating, live run diagram via WS topic `workflow.run:<id>`.

## Files

| file | what |
|---|---|
| `graph.ts` | graph schema/normalization (`type`/`data` aliases accepted), validation (readable messages), back-edge (loop) detection, edge shorthands |
| `expression.ts` | safe expression language for conditions (tokenizer + Pratt parser, no `eval`, no prototype access) |
| `template.ts` | `{{expr | filter}}` rendering (`default`, `json`, `upper`, `lower`, `trim`, `join`, `truncate`), `renderDeep` keeps raw types for whole-value placeholders |
| `planner.ts` | pure scheduling: readiness/joins, dead-path elimination (skips), edge evaluation, loop bodies |
| `engine.ts` | `WorkflowEngine`: the facade the service and the tests use; each method delegates to `engine/` |
| `engine/core.ts` | `EngineCore`: the engine state (per-run locks, active steps, in-flight work, graph cache, log buffers, CI cache, timers), run events, `view`, `buildScope` |
| `engine/<domain>.ts` | the engine functions, each taking the `EngineCore`: `start.ts` (start a run), `advance.ts` (plan and launch executors), `complete.ts` (apply a step outcome, review and choice notifications), `gates.ts` (approval gates), `manual.ts` (choices, human tasks, manual results, reviews, skipped reviewers, linked tasks), `lifecycle.ts` (artifacts, cancel, retry, flow budget), `revision.ts` (revision runs), `runner-holds.ts` (steps waiting for a device, through the `runnerHold` codec), `recovery.ts` (`recover()` after a restart) |
| `executors.ts` | the executor table `EXECUTORS` (`satisfies Record<WorkflowNodeKind, Executor>`), `renderInput` and the re-exports the engine uses |
| `executors/<kind>.ts` | one node executor per file: `agent.ts` (via `agents.runAgent`, remote A2A agents), `action.ts` (marketplace / app plugin / `builtin-actions.ts` `hive.*`), `approval.ts`, `human-task.ts`, `condition.ts`, `decision.ts`, `start.ts`, `end.ts`; shared parts in `context.ts`, `output.ts`, `step-setup.ts`, `actors.ts`, `util.ts` |
| `executors/runner-hold.ts` | placing a step on a runner (`stepRunner`, `parkForRunner`) and the zod codec `runnerHoldJson` between a `RunnerHold` and the JSON stored in a step's output and meta |
| `store.ts` | SQL (tables `workflows`, `workflow_versions`, `workflow_runs`, `workflow_steps`, `workflow_approvals`, `workflow_artifacts`) |
| `service.ts` | `WorkflowsService` + definitions CRUD + marketplace import |
| `routes/` | REST under `/api/workflows`, one file per resource (`index.ts` registers them) |
| `templates.ts` | built-in starting templates (Empty, Agent + approval, Feature delivery, Bugfix from Sentry, Code review PR) |
| `catalog.ts` | what a workflow in the org can reference (agents, members, actions, remote agents): `GET /catalog` and the draft inventory |
| `draft.ts` | PLQ-528: workflow draft from a plain-language description (prompt, parsing, sanitizing, bounded repairs) |
| `long-flow.ts` | PLQ-561 (D57): which "Decide and report" mode a run uses (`resolveRunLongFlow`), the request its agent steps get |
| `results/` | PLQ-918 (D186): factory results. `recording.ts` (SQL that records pull requests, their runs and rework), `tracker.ts` (GitHub events and the periodic check), `load.ts` (reads and access), `figures.ts` (pure calculation) |
| `streams/` | PLQ-917 (D191): work streams. `core.ts` (queue and sweep per stream, spend, notifications), `advance.ts` (settle runs and pull requests, start what is ready), `actions.ts` (what a person does), `plan.ts` (validation, hash), `prompts.ts`, `definitions.ts` (the two hidden workflows), `store.ts` (SQL), `view.ts` (what each viewer sees), `dashboard.ts` |
| `evidence/` | PLQ-910 (D185): the evidence pack of a run, see "Evidence pack" |
| `document-review/` | PLQ-978 (D7): what a gate on a requirements document shows first, see "Requirements document at a gate" |
| `deploy/` | PLQ-920 (D193): errors in Sentry after a deploy, see "After a deploy" |
| `merge/` | PLQ-909 (D188): a person merges the pull request of a run, see "Merging a pull request" |
| `stages/` | PLQ-914 (D192): the stage of a task. `stages.ts` (pure rules), `load.ts` (one load for a board, one task with what waits and its cost) |
| `revision.ts` | PLQ-561 part 6 (D57): revision runs from a decision point (what is copied, the flow id, repeated external effects) |
| `dashboard.ts`, `payer-block.ts`, `blocked-work.ts` | what the module puts in "Needs you": gates, reviews, human tasks, steps blocked on the payer (D176) or without a device, and how many steps wait for each (D190) |

## Graph format (`WorkflowGraph` from contracts)

```jsonc
{ "nodes": [{ "id": "plan", "kind": "agent", "label": "Plan", "position": {"x":0,"y":130},
              "config": { "agentSlug": "tech-planner", "instruction": "Plan for {{task.title}}", "artifact": {"name":"plan"} } }],
  "edges": [{ "id": "e1", "source": "gate", "target": "plan", "condition": "reject" }] }
```

Node config: see the doc comment at the top of `graph.ts`. An agent step may set `provider` and
`model` (PLQ-539, select fields in the editor; the agents module checks them); its output always
carries `agentRunId`, `provider` and `model` of the run that produced the result. A review step may set
`reviewers` (PLQ-540, D52: one `ReviewerSpec`, `[]` = none, absent = the agent's setting) and
`authorStep`; the run gets `context.authorModels` from that step, or from every earlier finished
agent step that worked in the task worktree, and the step logs and outputs the `reviewer` choice.
With 2-3 reviewers (the step's `reviewers`, else the agent's `reviewModels`) the step is a
**multi-model review** (PLQ-541, D52, `multi-review.ts`): one agent run per reviewer (started in
order, so "different from the author" avoids the models already taken: `context.otherReviewers`),
all on the same payer (D9), each on its own provider's window; the reviewers are told not to
publish anything. Their JSON blocks' `findings` are merged (`mergeReviews` in contracts: same file,
lines within 3 and similar titles; unclear pairs go to one `agents.quickJudge` call, the heuristic
decides when the judge is unavailable, e.g. when the payer has no online device, PLQ-571), ranked by severity, then by the number of models. Output:
`verdict` (`request_changes` when any reviewer has a blocker / major), `blockers`, `majors`,
`securityRisk` (any), `findings`, `reviewers`, `authors`, `judge` and the Markdown `result`. A
reviewer blocked on the payer makes the step wait (`payerBlocked`, `blockedReviewers`): "Hand off…"
or `POST /runs/:runId/steps/:nodeId/skip-reviewer {index}` (run principal or admin, never an API
token) start a fresh attempt that carries the finished reviews (`meta.reviewCarry`). Any other
reviewer failure fails the step. Edge `condition`: empty = always
(from an approval: approve path), `approve`/`reject`, `true`/`false` (from conditions), `else`, or any
expression (`output`, `decision`, `result`, `comment`, `steps.<id>.*`, `context.*`, `task.*` in scope).
Joins: a node waits for all its non-loop incoming edges to settle (`config.join: 'any'` starts on the
first). A taken back edge (e.g. rejection → back to implementation) resets the loop body to new
attempts (`maxIterations`, default 20, at most 100). Template scope: `context.*` (also top level), `task.*`,
`project.*`, `run.*`, `workflow.*`, `steps.<nodeId>.{result,status,output,…}`, `prev` (output of the
step that led here), `artifacts.<name>` (content) + `artifactDocs.<name>.{title,docId}`, `approvals.<nodeId>.{decision,comment}`, `inputs.*` (start-node inputs = context), `lastRejection.{comment,…}`, `now`.

`matches` runs the author's pattern (max 200 characters) in the shared regex worker (`regexSandbox`, `core/regex-sandbox.ts`),
never on the event loop: `withMatches` (`matches.ts`) evaluates, asks the worker for the matches it met and evaluates again.
Limits: 500 ms per match, 1 s per evaluation; over them the expression fails with "took too long" (an edge counts as not taken).

## Engine semantics

- **Needs a task (D104):** a definition whose step templates reference `task` has `needsTask: true`
  (`workflowNeedsTask` in contracts). `engine/start.ts` refuses to start it without a task (400) for every
  starter, before any step runs.
- Every node gets a `pending` step at start; one `workflow_steps` row per attempt; edge states in
  `workflow_runs.state.edges`. All transitions run under a per-run lock + `SELECT … FOR UPDATE`.
- Run status: `running` (something running), `blocked` (only gates/human tasks waiting), terminal
  `succeeded` / `failed` / `cancelled`. Reaching an `end` node finishes the run (`outcome: failed` possible).
- Approval: approvers = user ids | `starter` | `project_admins`; `mode: all` needs everyone; members
  who are not approvers get 403 (admins/owners may override); reject needs a comment; approve checks
  `requiredArtifacts`. Rejection follows the `reject` path when one exists, else fails the run
  (`onReject: 'fail'` forces failure). Approvers get a `notification`, a chat DM (with the run starter,
  or with the agent that did the work when the approver started it) and `workflow.approval.requested`.
- human_task: creates a task via `tasks.createTask` (linked to the run); completes when `task.updated`
  moves it to `done` (`doneStatuses` configurable) or manually (`POST …/steps/:nodeId/complete`).
- Artifacts: `artifact` config on agent/action nodes, `hive.save_artifact`, or `POST …/artifacts` →
  `knowledge.write({ type: 'artifact' })` (inline fallback when knowledge is down) + link on the task.
- **Keys only the engine sets** (`run-context.ts`, D9, D5): `task`, `project`, `ciTarget` and the old
  `stepExecutors` are removed from every caller-supplied context (start body, automation action, `hive.set`,
  copied `hive.set` values of a revision). Who runs a handed off step is not in the context at all: it is
  `workflow_runs.step_executors` (migration 520), written only by `handoffStep`.
- Built-in actions stay in the run's organization: `hive.update_task` refuses a task of another one,
  `hive.notify` reaches only org members, and `hive.post_message` of a run without a person to act for
  posts only to a public channel (with one, chat checks that the person can write there).
- Recovery (`onReady`, `#recoveryPlan`): steps left `running` by a dead process:
  agent: its agent run succeeded → result taken; still alive (device / Hive5 Core) → re-attach
  (new attempt, same idempotency key → `runAgent({ idempotencyKey })` returns the live run); else re-run.
  approval with an opened gate → stays open. action that reached its integration (`meta.actionStartedAt`)
  → `checkActionEffect` asks the integration: `found` → succeeded (`output.idempotent`), `not_found`
  (provably not executed / safe to repeat) → re-run with the same key, `unknown` → **`needs_review`**.
  Anything else → re-run (human tasks reuse their task via the key).

## Reliability (v2)

- **Idempotency keys**: every step attempt gets `workflow_steps.idempotency_key` =
  `workflowStepIdempotencyKey(runId, nodeId, attempt)`; an attempt that re-runs an interrupted one
  inherits the key (`ExecContext.recovered`). App actions receive it as `params.idempotencyKey`
  (the plugins mark the effect: GitHub hidden `<!-- hive:<key> -->`, Sentry note `hive:<ref>`,
  Linear client-chosen comment/issue ids). Retries inside one attempt look for the effect first.
- **Checks**: app plugins expose `actionChecks[action].check(ctx, input, key)` (duck-typed, see
  `plugins/*/0.1.0/extensions.ts`); built-ins: `hive.create_task` (task dedupe key), `hive.save_artifact`
  (artifact of a step with the key), `hive.set|update_task|notify` (safe to repeat), `hive.post_message`
  (unknown → review). Reached through `marketplace.getAppContext`, fallback `apps.checkAction` (D100).
- **`needs_review`** ("Review manually"): run is `blocked`; `step.review = { reason, requestedAt, decision… }`;
  `workflow.review.requested` + notification to the run principal and admins.
  `POST /runs/:runId/steps/:nodeId/review {decision: accept|retry|reject, comment}` (run principal or
  admin; reject needs a comment): accept = "Mark as done" (succeeded, `output.manual`), retry =
  "Retry" (new attempt, same key), reject = step + run fail. Service: `WorkflowsService.reviewStep`.
- **Idempotent starts**: `startRun({ idempotencyKey })` (`workflow_runs.idempotency_key`, unique per
  org) returns the existing run; automations pass `automation:<runId>:<action>:<workflowId>`,
  the REST start accepts a client key (`user:<id>:<key>`).
- **Gate protection**: `PUT /:id` by a non-admin (even the author) is 403 when `approvalChanges(prev,
  next)` reports a removed gate or changed approvers / mode / minApprovals / criteria /
  requiredArtifacts / decision routing. Adding gates and other edits stay allowed. The editor locks
  saved gates for non-admins (`lockedApprovalIds`).

## REST (`/api/workflows`)

`GET /` · `POST /` (`{name, description?, projectId?, graph? | templateId?}`) · `GET /templates` ·
`POST /validate` · `POST /draft` (PLQ-528, never saves) · `GET /catalog` (agents, members, actions for the editor) · `GET /approvals/pending` ·
`GET /runs?workflowId&taskId&status(=active)&limit&before` · `GET /runs/:runId` (run + graph + approvals + artifacts) ·
`POST /runs/:runId/approvals/:nodeId` (`{decision, comment?}`) · `POST /runs/:runId/steps/:nodeId/complete` ·
`GET /runs/:runId/approvals/:nodeId/document` · `GET|POST /runs/:runId/evidence` · `GET /runs/:runId/evidence/files/:fileId` ·
`GET /runs/:runId/pull-requests` · `GET /tasks/:taskId/pull-requests` · `GET /projects/:projectId/task-stages` · `GET /tasks/:taskId/progress` (D192) · `POST /runs/:runId/pull-requests/:pullRequestId/merge` (D188) ·
`GET /runs/:runId/deploy-checks` · `GET /tasks/:taskId/deploy-checks` · `POST /deploy-checks/:id/fix-task` · `POST /deploy-checks/:id/dismiss` · `GET|PUT /deploy-checks/projects/:projectId` (D193) ·
`POST /runs/:runId/cancel` · `POST /runs/:runId/retry` · `POST /runs/:runId/artifacts` ·
`GET /results?from&to&projectId(=none)&workflowId&agentId` · `GET /results/runs?measure&…` (D186) · `GET /tasks?projectId` · `GET /tasks/:taskId` · `GET /:id` (+ versions, issues) · `GET /:id/versions/:v` ·
`PUT /:id` (graph change ⇒ new version; graphs are compared key-order-insensitively with `canonicalJson`, since `jsonb` reorders keys, so re-saving an identical graph keeps the version, PLQ-675) · `POST /:id/duplicate` · `DELETE /:id` (archive) · `POST /:id/runs`.

Gate decisions and criteria, step completion / review / choice, gate rules and removing or changing a
saved gate need an app session: a personal API token gets 403 (D151, `requirePersonInApp`).

## Draft from a description (PLQ-528)

`POST /draft` (`workflowDraftRequestSchema` → `workflowDraftResponseSchema`, `packages/contracts/src/workflow-draft.ts`;
capability `workflow-draft`). One tool-less model call through `agents.quickJudge` on the provider's
default model, paid by the person asking (`resolveRunPayer`, D9; no account → 409 `payer_no_account`,
limit → 409 `limit_exhausted`, never another account). PLQ-571 (D60 f2): the call is a judge job on
an online device the person owns (HIVE5-CORE §10.7); none online → 409 `payer_no_device`
(`details.reason`: `no_device` / `device_outdated`; the dialog says "Connect a device" and links
Settings → Devices). The answer is parsed with `graphSchema`; schema
or `validateGraph` errors go back to the model with the list, at most `MAX_REPAIRS` (2) times, then
422 `workflow_draft_failed` (`details.errors`). Enforced in code (`sanitizeDraftGraph`), not only in
the prompt: unknown agents / remote agents / actions / people are removed and listed in `unknowns`
(the node keeps its "choose an agent / action" error in `issues`); approval nodes keep only gate
settings (approvers and required people are members or `starter` / `project_admins` / `org_admins` /
`task_assignee`, never an agent; anything like an "approved" flag is dropped), so a draft gate always
waits for a person (D5, D7, D17); agent nodes get no `runner` / `model`. A description that asks for an
approval but yields no approval node is sent back once more and, if still missing, reported in
`unknowns`. Refinement (`previous` + `instruction`) reports removed or weakened gates in `gateChanges`.
The trigger is a suggestion only (no automation is created). The description and instruction are
fenced in the prompt as data. Nothing is written to the database.

## Service & events

`WorkflowsService`: `startRun`, `approveGate`, `getRun` (+ merged: `cancelRun`, `getDefinition`,
`getDefinitionBySlug`, `listRuns`). Events: `workflow.run.updated` (topic; the org gets a status-only
copy), `workflow.step.updated` (topic), `workflow.approval.requested|decided` and
`workflow.review.decided` (topic; the org gets a copy without the comment), plus
`workflow.definition.changed` (org) and `workflow.artifact.created` (topic). Topic authorizer
`workflow.run` = a participant of the run (`participants.ts`).

**Who reads a workflow run (D66 c1, PLQ-608).** `GET /runs` lists every run of the org (filter
`projectId=<id>` or `projectId=none`; the web defaults to the current project, D66 e2) and every
member sees that a run exists and its status. The run page (`GET /runs/:runId`: context, step input,
output and log, gates, artifacts), the `workflow.run:<id>` topic and adding an artifact are only for
participants (`participants.ts`, one SQL predicate `store.participantSql` plus live checks):

- the starter and the acting user (payer, D9);
- the workflow author;
- people with a gate role on the run (D17): approvers, deciders the gate rules name (people and
  roles, stored when the gate opened or matching now) and anyone who decided a gate;
- step executors: the executor of a handed-off step, a step's payer, the assignee of a human task
  step (stored `assigneeId` or the task's current assignee) and whoever completed a step by hand
  (`meta.completedBy`, written only by `completeLocked` for a person's request; migration 545 backfills it).

Everyone else (admins included, d1) gets `restricted: true` with the run's status, timing and step
statuses only; admins also see the error and may still cancel. The admin override (an admin may
decide any gate) is not a gate role: an admin the gate does not name sees the status only, like
for any other run (D66 "no admin override"). A step's transcript follows the agents rule (payer and
executor, PLQ-607). The Dashboard shows a finished run's error only to participants and admins and
new artifacts only to participants. The service `listRuns` (server-side callers) is unchanged.

A step's `output` holds what agents, remote agents and apps answered, so it never decides who reads a
run: `output.completedBy` is for display only (PLQ-924). A fact that grants access goes into `meta`.

A run on a task made from a conversation holds the transcript only when the person who started it may read the
channel; an unattended start gets it only for a public channel (D197, `engine/start.ts`, `engine/revision.ts`). It is
stored for the steps, but no view or live event shows it: `conversation-text.ts` replaces it wherever the context or
a step quotes it.

## Evidence pack (PLQ-910, D185)

`evidence: { criteria: '<artifact>' }` on an agent step makes its prompt list the acceptance criteria and
records the answer; on a gate it shows the pack. One document per workflow (`evidence/config.ts`).

- `criteria.ts` reads `- **AC-1**: text` lines (headings too, a table when there is no list) from the
  document version the latest approved gate required. A criterion's key is its id plus a hash of its text, so a
  reworded criterion does not keep old proof. `(CI: check name)` at the end names its CI check.
- `report.ts` parses the agent's `criteria` and `risks`. It keeps known fields only: links are http(s), a file
  or a `source` in the answer is ignored. `record.ts` stores it as `source = 'agent'` in the transaction
  that finishes the step.
- `status.ts` decides the status. Only a person or a CI check named in the approved document, on the tree of
  the current result version (`agents.latestResultVersion`), gives `proven`; an agent gives `claimed`.
- `ci.ts` reads the gate's `ciTarget`, then the trusted run context, then the `prUrl` of an agent, and that one
  only in a repository of the project.
- `add.ts` + `files.ts`: proof of a person, with files in Hive5's storage (type sniffed, size and count limits,
  unused files swept). The file route serves participants only, sandboxed, and shows only images and video inline.
- `browser.ts` (D189): `agentWorkflows.recordBrowserCheck` stores the browser check of an agent whose step is
  still open, for one criterion. A step keeps its last check per criterion, phase and screen size, and an
  impossible check never replaces a done one. Files carry `agent_run_id` (WebP, or one WebM recording of at most
  6 MiB per check, D230; 60 files per run). A done "after"
  check counts as the proof of a claim; when every "after" check was impossible the agent's word does not count.
- Other modules read `ctx.services.workflows.evidencePack({ runId, viewerId })`: `null` without the setting or
  for a viewer who is not a participant. `summary` has the counts. `workflow.evidence.changed` says when to reload.

- `commands.ts` + `command-store.ts` (D239): `(Device: name)` at the end of a criterion names a command of the project
  environment. `POST /runs/:id/evidence/commands` starts the named ones on the device that made the result: only for an
  approved document, the current version, and a click of the device's owner. Rows are kept per attempt and written only
  by the server while they are open; a restart ends open ones as `interrupted`. Exit code 0 is the status `passed`,
  which is not `proven`. An older version or a changed command does not count.

Known gaps: agents attach only screenshots and recordings of browser checks; a change made
outside Hive5 creates no result version; the editor has no field for the setting.

## Requirements document at a gate (PLQ-978, D7)

While a gate waits on an artifact of type `prd` (or on the document with the workflow's criteria), its card on the run
page opens with a review of the latest version: open questions, what changed, acceptance criteria, the whole
document. The route answers only for participants of the run, and `null` for any other gate or a decided one.

- `questions.ts` reads `- **Q-1**: text` with an indented `Why:` line and options, at most one marked `(suggested)`.
  Without such ids it takes the lines under a heading like "Open questions" as questions without options. At most 20
  questions are shown; the answer says how many are left out.
- `changes.ts` compares `R-`, `FR-`, `NFR-`, `REQ-` and `AC-` items by id. `load.ts` compares with the version that the last
  decision on this document in this run was about, not only with the previous one.
- The document is data: the server returns plain strings, the page shows them as text and the whole document
  through `Markdown`. Nothing in it can answer a question or decide the gate.
- The answers are text in the person's decision comment. A suggested option is only preselected. Open questions do not
  block an approval, the page asks once. When several people approve, `approvals.<gate>.comment` joins all their
  comments (`gateComment`), so no answer is lost for the next steps.

Known gap: a workflow installed before `feature-delivery` 0.1.2 shows the review, but its planning step gets the
answers only after an update, because its instruction does not quote the approval comment.

## Dependencies on other modules (all optional, resolved at call time)

agents (`runAgent`, `getAgent(BySlug)`, `listAgents`, `getRun`), chat (`ensureDirectChannel`,
`postMessage`), tasks (`createTask`, `updateTask`, `getTask`, optional `listTasks(filter)`), knowledge
(`write`), marketplace (`runAppAction` preferred, then `getAppContext`, else plugin + installation
settings; `getWorkflowGraph` for imports; `marketplace.installed|updated|uninstalled` events).

Tests: `planner.test.ts`, `expression.test.ts` (pure), `engine.test.ts` (real Postgres, fake
services from `test-fakes.ts`, incl. a restart/recovery test) and `reliability.test.ts` (crash during an
action: found / not found / unknown → review → retry / mark done / reject, agent re-attach, idempotent
starts, gate protection).

Migration `502_workflows_reliability.sql`: `needs_review` status, `workflow_steps.idempotency_key|review`,
`workflow_runs.idempotency_key`.

Shared changes to make after the parallel phase (contracts / plugin-sdk are frozen): `AppPlugin.actionChecks`
and `AppPlugin.pollers` in `@hive/plugin-sdk` (now local shims in the plugins), `reviewStep` required on
`WorkflowsService`, `RunAgentOptions.idempotencyKey` honoured by the agents module (re-attach).

## v3: gate rules card, agent approvals, run provenance (PLAN §15.1 p.3a, 3b, 12)

Files: `gate-rules.ts` (pure evaluation, merging of rule levels, criteria checklist parsing),
`gates.ts` (context loading: rule levels, authors, members, CI target/status cache, provenance).
Migrations `503_workflows_gate_rules.sql` (table `workflow_gate_rules`; on `workflow_approvals`:
`rule_levels`, `checklist`, `agent_opinions`, `card`, `ci_target`, `decider_ids`) and
`504_workflows_provenance.sql` (`workflow_runs.provenance`).

**Rule levels.** Org and project defaults (`workflow_gate_rules`, admins only:
`GET /gate-rules`, `PUT /gate-rules/org`, `PUT|DELETE /gate-rules/projects/:projectId`, web:
Settings → Gate rules) plus the approval node (`requiredRoles`, `requiredUsers`,
`requiredChecks`, `independentReview`, `ciRepo`/`ciRef`/`ciPullNumber`; protected like the other
gate fields; a member cannot change them on a saved workflow). Levels only add requirements: the
highest `minApprovals` wins, lists are unions, independent review is on if any level enables it; a
requirement's `source` is the most general level that imposes it. A gate snapshots the levels when
it opens (`rule_levels`), so a running gate keeps its rules.

**Card** (`WorkflowApproval.card`, also `WorkflowStep.rules`, event `workflow.gate.rules.changed`):
`no_agent_substitute` (always), `approvers` (the node's approvers / mode / minApprovals; an admin who
is not an approver may override this one only), `min_approvals` (org/project), `role:<role>`,
`user:<id>`, `independent_review`, `criteria:<cN>` (acceptance criteria written as a list become a
checklist; free text stays text), `artifact:<name>`, `ci:<check>`. Each has `state` (met / pending /
failed), `source` and a readable `detail`. **The gate passes only when every requirement is met**;
any eligible person's rejection closes it (reject path or failure, as before).

**Decisions.** Deciders = node approvers ∪ required people ∪ holders of required roles ∪ admins
(`decider_ids` stores the extra people; they get the request too). Every human decision is recorded;
when the card is not green yet the gate stays blocked (`Approval (1/2), waiting for: …`) and
passes later when the missing piece arrives (criteria ticked: `POST /runs/:runId/approvals/:nodeId/criteria
{itemId, checked}`, CI green: `POST …/rules/refresh` or the 60 s re-check `pollCiGates`
(`HIVE_WORKFLOW_GATE_POLL_MS`, 0 = off), artifact saved). The approve body may carry
`checkedCriteria` (omitted = approving confirms every criterion: older clients, dashboard).
`GET /runs/:runId` returns `gateAccess[approvalId] = { canDecide, canApprove, reason }` so the UI
explains why the viewer cannot approve.

**Agents (p.3a).** `WorkflowsService.decideGateAsAgent({ runId, nodeId, agentId, decision, onBehalfOfOwner? })`
records the decision as an *opinion* attributed to the agent's owner (`agent_opinions`); from a run
without the owner's authority (`onBehalfOfOwner: false`) it is the agent's alone (no "on behalf of").
The agent tool `workflow_gate_decide` only reaches the gate of the run the agent works in, other
gates need the owner's authority. It never
counts toward any human requirement, so it never passes or rejects a gate. With independent review
the work's authors, the run initiator and the task assignee (for an agent initiator / assignee: its
owner), cannot approve (403 with an explanation) and their earlier approvals do not count.

**CI checks.** Target from trusted sources only: node `ciRepo`/`ciRef`/`ciPullNumber` (the workflow
author's config), else the target the engine stored at start in `context.ciTarget`; a verified
webhook payload (`provenance.kind = webhook`, passed by automations: `trigger.pr.headSha`,
`trigger.pull_request.head.sha`, `repo`, `sha`, `number` …) or the GitHub pull request the task is
linked to (`task.source.url` = `https://github.com/<owner>/<repo>/pull/<n>`). Free-form start
context (a manual start, a manual automation run) never points the checks, and a `ciTarget` in it
is dropped. Status from `github.ciChecks` (module `integrations-github`, D97; GitHub check runs + commit statuses with the org
token; 30 s cache). An org/project-level check without a trusted target stays **pending** ("No
commit or pull request…"): an admin's approval waives it; workflow-level ones are pending too.
Not configured → pending with an explanation.

**CI checks per repository (PLQ-457, D36).** A required check may name a repository:
`build@payments` (a project repository slug) or `build@acme/web` (GitHub owner/name), parsed by
`parseCiCheckRef` (the part after the last `@`). It applies only when the gate checks that
repository: the CI target's (`ciTarget.repo` / `ciTarget.repoId`), else the run's task repository.
When the repository is unknown every rule applies, so a rule is never dropped by leaving the
target out. The CI target keeps the webhook payload's `repoId`, and a node's `ciRepo` may be a slug
of the run project's repositories (resolved when the gate opens). `PUT /gate-rules/projects/:id`
refuses a repository the project does not have, `PUT /gate-rules/org` one the org does not have.

**Run project.** The run's project decides which project rules apply, so it is fixed: with a task
it is the task's project (an explicit different `projectId` → 400), a project-bound workflow runs
only in its project (400 otherwise).

**Task / PR context.** `GET /gates?taskId=` → cards of open gates of the task's runs and, for a task
linked to a GitHub PR, of every open gate checking that PR (`pullRequest: { repo, number }`);
`GET /gates?repo=owner/name&number=N` → gates checking a PR. The web shows them in the task panel
("Approval gates", with a link to the PR). The card is not posted to GitHub (no check run or PR
comment yet). The dashboard decision carries `ref.rulesMet|rulesTotal|rulesSatisfied` and a short
summary in `detail`.

**Provenance (p.3b).** Every run stores `provenance` (`RunProvenance`): REST start → `user`
(on behalf of the owner), started by an agent → `agent`, system → `event`; callers acting for a
trigger pass `StartWorkflowRunInput.provenance` (automations). An explicit record never gains
authority: webhooks and events never act with the owner's authority, a third person's `user`
run neither. Shown in the run header and the runs list.

**The least-privilege rule.** A run whose provenance has `onBehalfOfOwner: false` still executes on
the acting user's account, but: every agent step gets `context.provenance = { kind: 'workflow',
sourceId: runId, onBehalfOfOwner: false }` (the agents module must then drop owner-private knowledge,
memories, personal integrations and auto-approved tools). Where it runs is the next section.

## Where automatic starts run (PLQ-574, D60 b2 with b1, a1)

Migration `515_workflows_run_where.sql`: `workflows.run_where` (null = any online device of the
author, `device:<id>` = one device of the author; a step pinned to a device keeps it) and an index
on held steps.

- **Which runs.** A run started by a schedule, a webhook or an event, or without the owner's
  authority (`isUnattendedRun`: `isUnattendedProvenance` or `startedByKind = 'system'`). A run started
  by hand with the owner's authority runs on the payer's preferred device (D65: a step names no
  device; a stored `config.runner` is ignored); a handed-off step uses the executor's choice.
- **Where.** `stepRunner` (`executors/runner-hold.ts`) passes the workflow's "Where to run" as `choice` to
  `resolveRunRunner` (through `unattendedRunnerOf`, contracts `run-where.ts`) with start
  `unattended`, queue `workflow`, the author's devices (`RunnersService.runRunnerDevices`). b1: only a
  device with a working sandbox and the network restriction. Still no owner authority (D5); only the place changed (it used to be forced to `server`).
  Agent steps, multi-model reviews (the same runner for every reviewer) and decision points (no
  runner: a person chooses) use it.
- **No runner (a1).** The step is `blocked` with `meta.runnerHold` / `output.runnerHold`
  (`RunnerHold`): `waiting` (deadline 24 h) or `blocked` (`no_device`, `device_unavailable`,
  `needs_sandbox`, `needs_network_restriction`, `timeout`, ...). "Hand off…" is offered at once
  (`resumePayerBlockedStep` accepts a hold); a blocked hold also tells the payer on the Notice
  Island (`notification` kind `approval`) and offers "Try again" (`POST
  /runs/:runId/steps/:nodeId/retry-runner`, `retryRunnerHold`).
- **Blocked on the payer** (`payer-block.ts`, D176). `meta.payerBlocked` (`no_account`, `limit`, `no_runner`) with `payerId`,
  `payerProvider` and `error`; `parsePayerBlock` (contracts) reads it and names the fix (`connect_account`, `free_limit`,
  `add_device`, `check_devices`). The payer gets a `workflow_blocked` Dashboard decision; `POST
  /runs/:runId/steps/:nodeId/retry-payer` starts a fresh attempt for the payer only (D9, D170), never an API token (D151).
- **Resume.** `runner.device.changed` (online) → `resumeRunnerHolds`: a fresh attempt of every
  waiting step of that payer for this device (or any of theirs); the first deadline and the folded
  occurrences carry over (`meta.runnerDeadline`, `meta.runnerCoalesced`). A sweep (every minute,
  `expireRunnerHolds`) turns a passed deadline into `blocked` (`timeout`).
- **Missed schedule occurrences** fold into one: `startRun` with a `schedule` provenance whose
  source already has a waiting run returns that run and counts `runnerHold.coalesced`.
- **Author changes** do not move the device: a chosen device of the old author no longer
  resolves (`device_unavailable`, c1) until someone picks again (`PUT /:id/run-where`, author or
  admin, a device of the author only).
- **Network restriction.** The device must support it, and since PLQ-573 the device job of an
  unattended start always carries it, whatever the agent's "Network access" says
  (`AgentRunNetwork.forced`; `npm run smoke` checks it on a real device, PLQ-578).
- **Run chip (PLQ-578, D15).** A `blocked` run whose only open steps hold on a device has
  `deviceHold` (`waiting` / `blocked`, `runDeviceHold` in contracts; run lists compute it from
  `openStepsOfRuns`): the chip shows the device state, never the amber "Waiting for a decision".

## Decision points and "Decide and report" per workflow (PLQ-561 part 5, D57)

Migration `507_workflows_long_flow.sql`: `workflows.long_flow` (+ `long_flow_set_by`, `long_flow_set_at`)
and `workflow_runs.long_flow`; existing rows stay NULL (`ask`).

**Decision point** (`kind: 'decision'`, advisory, never a gate, D7). Config `{ question, agentSlug? |
agentId?, context?, workspace? }`. Its options are its outgoing edges in graph order, lettered A-F
(`decisionOptions`); the label is the edge's, else the target's. Edge conditions are ignored
(`classifyEdge` → `option`: taken when it is the chosen `edgeId`). Validation: 2-6 edges (error),
unlabelled edges, conditions and no recommending agent (warnings). The recommending agent is the
node's agent, else the agent of the step that led here (`prev.agentId`); it gets one agent run
(idempotency key of the step) and ends with `{"choice","reason","impact"}`, parsed as data.
- `ask` mode (default): the step is `blocked` with `options`, `recommendation` and `waiting: true`;
  the run principal and admins get a notification. `POST /runs/:runId/steps/:nodeId/choose {key,
  comment?}` (run principal or admin, app session only, 403 for an API token) completes it with
  `decidedBy: 'person'`; only an option of the node (400), only while it waits (409).
- "Decide and report" mode: the recommendation is taken, recorded with
  `agents.recordDecision` on the deciding agent run (`source: 'workflow_node'`, `workflowNodeId`,
  checkpoint `stepAttempt`; flow = the workflow run) and the run continues on that edge
  (`decidedBy: 'agent'`, `agentDecisionId`). An `irreversible` estimate, a missing / unknown option
  or reason, a failed agent run or a refused record make the point wait for a person instead.
- Turning a gate into a decision point is a removed gate (`approvalChanges`): 403 for a non-admin.
  A draft (PLQ-528) never adds a decision point (repair error), so it never replaces a gate with one;
  decision points already in the previous draft are kept.

**Mode per workflow.** `PUT /:id/long-flow {longFlow: LongFlowSettings}`: the author or an admin
(403 `workflowLongFlowAuthorOrAdmin`), switched on only in an app session (403
`decideAndReportApiToken`); `{mode: 'ask'}` clears it. `resolveRunLongFlow` fixes the run's mode at
start (`workflow_runs.long_flow`, `WorkflowRun.longFlow`; the reason when the default is not used
goes to the start step's log):
- by hand (`POST /:id/runs`, optional `longFlow`): the person's choice (`ask` always; on only in the
  app as the payer or an admin), else the default when started in the app; an API token start asks;
- event / schedule / webhook: the default only when the author set it (`long_flow_set_by`) and the
  author pays (D9); still no owner authority (D5);
- started by an agent: never. Service starts without `longFlow.via` do not get the default.
Agent steps (single, multi-review) and decision points pass `LongFlowRequest { settings,
enabledBy, via, flowId: run id }` to `runAgent`, so the agents module checks it again. "Plan first"
is one stop per workflow run: the first agent step claims it (`claimPlanStop`), later ones get
`planFirstAtStart: false`; a decision point never plans. A step handed off to another person asks.

**Flow budget (PLQ-561 PR 7).** In a decide-and-report run every agent step and decision point asks
`agents.checkFlowBudget({ orgId, flowId: run id, payerId, budget, providers, workflowRunId,
startingRuns })` before its agent run(s) start (a multi-model review counts its reviewers). Not
allowed: the step waits `blocked` with `meta.flowBudgetParked` (the agents module adds the
`flow_budget` Dashboard decision and notifies the payer). `agent.flow_budget.decided` (server only):
`continue` starts every parked step again as a new attempt (it checks the raised budget first),
`end` cancels the run. A decision taken while the server was down is picked up by `recover()`
(`getFlowBudget`: `active` → continue, `ended` → end). The workflow default and the start dialog
carry `resumeAfterReset` (D19 "Resume after reset", chosen up front).


## Revision runs from a decision point (PLQ-561 part 6, D57)

Migration `511_workflows_revision_runs.sql`: `workflow_runs.revision_of`, `from_node`, `flow_id`,
`revision` (the change: key, previous key, decision id, who, comment); existing rows stay NULL.

`WorkflowsService.startRevision({ runId, nodeId, key, actingUserId, via, requestId, decisionId?,
comment?, stopRunning? })`, called by the agents module when a person changes a workflow node's agent
decision ("Change to…", `POST /api/agents/decisions/:id/change`). Only `via: 'app'` (403
`revisionApiToken`). The original run stays as the record; the revision is a new run:
- **Who pays:** the person who clicked starts it (`startedBy` / `acting_user_id`), so `resolveRunPayer`
  names them as for any manual start (D9). Accepted handoffs of the original (`workflow_runs.step_executors`)
  are dropped. Its provenance never has more authority than the original's (a webhook-started flow
  stays without the owner's authority, D5).
- **What is copied** (`revisionPlan`): every node the decision point does not lead to (forward edges)
  whose latest step `succeeded` or was `skipped`: status, input, output, log, times, `meta.copiedFrom`;
  no idempotency key. Decided gates of copied approval steps come along (`approvals.*` in templates);
  artifacts of copied steps (and the run's own) by reference (same `doc_id` and body). The context is
  the start step's context plus copied `hive.set` values. Edge states of copied steps' forward edges.
- **From the node:** the decision step gets the changed option (`decidedBy: 'person'`,
  `previousChoice`, `revisionOf`; kept in `meta.revisionChoice` so `recover()` applies it after a
  restart), and the run continues along that edge. Everything the point leads to, and anything open
  or failed in the original, runs again with new idempotency keys (`<revision run id>:<node>:<attempt>`).
- **Repeated external effects:** an action step (not `hive.set` / `hive.save_artifact`) whose action
  reached its integration in an earlier run of the chain (`meta.actionStartedAt`) does not run on
  its own: it goes to `needs_review` ("This step already ran the action X in run N. Run it again?"),
  output = the earlier output + `repeatOf`. "Retry" runs it with the revision's key, "Mark as done"
  keeps the earlier effect (the existing review mechanism of migration 502).
- **Gates wait again (D7):** gates the revision reaches open fresh; an open gate is never inherited
  (the stopped original cancels its own).
- **One run per flow at a time:** runs of the same flow still `running` / `blocked` (the original, an
  earlier revision; they share the task worktree) answer 409 `workflow_run_running`
  (`WorkflowRunRunningDetails`: run ids, node, label) unless `stopRunning`, which cancels them first.
- **Idempotent click:** `workflow_runs.idempotency_key = revision:<run>:<node>:<requestId>`; the same
  request returns the same run (`replayed: true`).
- **Flow budget:** the revision belongs to the original's flow (`flow_id` = the first run of the
  chain, `flowIdOf`). Its agent steps and decision points ask `checkFlowBudget` with that flow id
  (and the revision as `workflowRunId`, so a park points at it), its agent runs get
  `LongFlowRequest.flowId` = the flow, so the runs and decisions of every revision count against one
  budget. The mode carries on switched on by the clicker (`enabledBy`, `via: 'app'`), without a second
  "plan first".
- **Views:** `WorkflowRun.flowId`, `revisionOf`, `revisions` ("Revision of run #…" / "Revised in run
  #…" on the run page); the run page's "Agent decisions" section is the `workflow.run.decisions` slot
  (filled by the agents module). `stepPayers` (node id to person) names who pays for a step after an
  accepted handoff (D9, D179); it is empty for people who only see the status (D66).

## Merging a pull request (PLQ-909, D188)

- `WorkflowEngine.mergePullRequest` has one caller, `routes/pull-requests.ts` (`requirePersonInApp`). It is not on
  `WorkflowsService`: keep it that way, `merge/merge.test.ts` checks both.
- `store.ts`: which pull requests belong to a run (`branch`, or `created` backed by a finished `github.create_pr` step that nobody
  filled in by hand) and the table `workflow_merges`. `gates-passed.ts`: is a gate in the way. `checks.ts`: every reason not
  to merge. `view.ts`: what the card shows, and settling a merge whose answer was lost. `merge.ts`: the merge, under the run's lock
  and one per pull request, then the optional completion of the human task.
- A block is a server message key, so the card and the refused request say the same.
- `workflow.pull_request.changed` (topic of the run) says when to reload.

Known gap: the task page is not subscribed to the topic of a run, so its card refreshes when it is opened or focused again.

## After a deploy (PLQ-920, D193)

What a deploy is, what is compared and the thresholds are in D193.

- `verdict.ts` is pure: figures in, verdict out. `schedule.ts` is pure too: the periods and when to look again.
- `watch.ts`: `DeployWatcher` sweeps every `HIVE_WORKFLOW_DEPLOY_CHECK_MS` (default 1 min, 0 = off). It adopts pull requests that
  `results/tracker.ts` found merged, claims one due check at a time (`next_check_at` is the lease) and reads Sentry only
  through `ctx.services.sentry`.
- `store.ts`: `openRegressionsFor` decides for whom a regression waits; `readableCheck` who may act on it.
- `view.ts` gives titles of Sentry errors only to people who may read a linked run. Don't put them in an event, a log, a decision or a task.
- Nothing here starts a run or changes an assignee: the fix task is created by a click (`requirePersonInApp`).

## Factory results (PLQ-918, D186)

The definitions are in D186; the calculation is only in `results/figures.ts`.

- **Recorded** from migration 540 on, nothing for the past: `github.create_pr` steps (`recordCreatedPullRequest`, in
  the transaction that completes the step), rework (`recordRework`: `gate_rejected` in `closeGate`, `decision_changed`
  in `startRevision`, `review_loop` when a loop puts an agent step back; `result_revised` is read from the agents'
  result versions) and `meta.waitingSince` on a decision that waits for a person. A new cause goes into
  `REWORK_CAUSES` (contracts) and calls `recordRework`.
- **Pull requests and runs**: `created` and `branch` (an agent run of the workflow run had the branch) start the clock, `flow`
  is a revision of such a run, `trigger` (the run's trusted `ciTarget` is this pull request) only adds cost and rework.
  Pull requests from forks and the branches `main` / `master` are never matched by branch.
- **Ends**: `github.pullRequest` after a `pull_request.*` event, else the time in the signed event; open ones are checked every
  `HIVE_WORKFLOW_PULL_REQUEST_CHECK_MS` (default 10 min, 0 = off), 20 at a time, older ones up to once a day.
- **Known gap**: polling (automations) does not put GitHub events on the bus, so without a webhook a pull request an agent
  opened itself is found only when somebody opens the run or its task while it is open (D188).

## Work streams (PLQ-917, D191)

A stream has no engine of its own: `advanceStream` compares the stored state with the runs and pull requests and starts what is ready. It runs after `workflow.run.updated`, a change of a tracked pull request, every action of a person, at startup and every minute, one at a time per stream.

- **No double start.** A task is claimed in one transaction (`claimTasks`: state, attempt, number of starts). The run is then created with the key `stream:<id>:task:<key>:<attempt>`, so a restart between the two finds the claim and repeats the same start; the engine returns the existing run.
- **Builtin workflows.** `workflows.builtin` marks the two definitions per organization. Lists and routes hide them, and `startRun` refuses them unless the caller names the same builtin.
- **REST**: `GET /streams?projectId` · `GET /streams/options?projectId` · `POST /streams` · `GET /streams/:id` · `POST /streams/:id/(approve|plan|replan|keep-plan|limits|pause|resume|cancel)` · `POST /streams/:id/tasks/:key/(retry|done)`. All but `pause` and `cancel` need a person in the app, not an API token.
- **Known gaps**: only GitHub merges are seen; other repositories need "Mark as done". The run page does not link back to its stream.

## Turned off in an org (PLQ-641, D86)

The module is optional. While an org admin has it off: `/api/workflows/*` answers 404
`module_off`; `startRun`, `startRevision` and `decideGateAsAgent` refuse with 404 `module_off`, so no
new run starts (by hand, from an automation's "start workflow", from a task, from an agent decision);
the tasks and chat pickers and the automation editor offer no workflow; agent runs in the org are
not given `workflow_gate_decide`. Runs that already run go on and finish (steps waiting for a person
on the run page wait until the module is on again). Data is kept; turning it on restores everything.
