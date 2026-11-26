# Server module: `workflows`

**Owner:** the `workflows` module agent. Work only inside `apps/server/src/modules/workflows/` (and
`apps/web/src/modules/workflows/` for the UI). Shared files are read-only — see `docs/ARCHITECTURE.md`.

Workflow z bramkami akceptacji (PLAN §8): versioned graph definitions, a durable engine (state in
Postgres, resumed after restart), nodes `start | end | agent | approval | condition | action | human_task`,
`{{variable}}` templating, live run diagram via WS topic `workflow.run:<id>`.

## Files

| file | what |
|---|---|
| `graph.ts` | graph schema/normalization (`type`/`data` aliases accepted), validation (Polish messages), back-edge (loop) detection, edge shorthands |
| `expression.ts` | safe expression language for conditions (tokenizer + Pratt parser, no `eval`, no prototype access) |
| `template.ts` | `{{expr | filter}}` rendering (`default`, `json`, `upper`, `lower`, `trim`, `join`, `truncate`), `renderDeep` keeps raw types for whole-value placeholders |
| `planner.ts` | pure scheduling: readiness/joins, dead-path elimination (skips), edge evaluation, loop bodies |
| `engine.ts` | `WorkflowEngine`: start, advance, complete, approvals, human tasks, artifacts, cancel, retry, `recover()` |
| `executors.ts` | node executors (agent via `agents.runAgent`, action via marketplace / app plugin / built-in `hive.*`, approval, human_task, condition) |
| `store.ts` | SQL (tables `workflows`, `workflow_versions`, `workflow_runs`, `workflow_steps`, `workflow_approvals`, `workflow_artifacts`) |
| `service.ts` | `WorkflowsService` + definitions CRUD + marketplace import |
| `routes.ts` | REST under `/api/workflows` |
| `templates.ts` | built-in starting templates (Pusty, Agent + akceptacja, Feature delivery, Bugfix z Sentry, Code review PR) |

## Graph format (`WorkflowGraph` from contracts)

```jsonc
{ "nodes": [{ "id": "plan", "kind": "agent", "label": "Plan", "position": {"x":0,"y":130},
              "config": { "agentSlug": "tech-planner", "instruction": "Plan dla {{task.title}}", "artifact": {"name":"plan"} } }],
  "edges": [{ "id": "e1", "source": "gate", "target": "plan", "condition": "reject" }] }
```

Node config: see the doc comment at the top of `graph.ts`. Edge `condition`: empty = always
(from an approval: approve path), `approve`/`reject`, `true`/`false` (from conditions), `else`, or any
expression (`output`, `decision`, `result`, `comment`, `steps.<id>.*`, `context.*`, `task.*` in scope).
Joins: a node waits for all its non-loop incoming edges to settle (`config.join: 'any'` starts on the
first). A taken back edge (e.g. rejection → back to implementation) resets the loop body to new
attempts (`maxIterations`, default 20). Template scope: `context.*` (also top level), `task.*`,
`project.*`, `run.*`, `workflow.*`, `steps.<nodeId>.{result,status,output,…}`, `prev` (output of the
step that led here), `artifacts.<name>` (content) + `artifactDocs.<name>.{title,docId}`, `approvals.<nodeId>.{decision,comment}`, `inputs.*` (start-node inputs = context), `lastRejection.{comment,…}`, `now`.

## Engine semantics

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
- Recovery (`onReady`, `#recoveryPlan`): steps left `running` by a dead process —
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
  (plugins ≥ 1.1.0 mark the effect: GitHub hidden `<!-- hive:<key> -->`, Sentry note `hive:<ref>`,
  Linear client-chosen comment/issue ids). Retries inside one attempt look for the effect first.
- **Checks**: app plugins expose `actionChecks[action].check(ctx, input, key)` (duck-typed, see
  `plugins/*/1.1.0/extensions.ts`); built-ins: `hive.create_task` (task dedupe key), `hive.save_artifact`
  (artifact of a step with the key), `hive.set|update_task|notify` (safe to repeat), `hive.post_message`
  (unknown → review). Reached through `marketplace.getAppContext`, fallback `automations.checkAppAction`.
- **`needs_review`** („Sprawdź ręcznie”): run is `blocked`; `step.review = { reason, requestedAt, decision… }`;
  `workflow.review.requested` + notification to the run principal and admins.
  `POST /runs/:runId/steps/:nodeId/review {decision: accept|retry|reject, comment}` (run principal or
  admin; reject needs a comment): accept = „Oznacz jako wykonane” (succeeded, `output.manual`), retry =
  „Ponów” (new attempt, same key), reject = step + run fail. Service: `WorkflowsService.reviewStep`.
- **Idempotent starts**: `startRun({ idempotencyKey })` (`workflow_runs.idempotency_key`, unique per
  org) returns the existing run; automations pass `automation:<runId>:<action>:<workflowId>`,
  the REST start accepts a client key (`user:<id>:<key>`).
- **Gate protection**: `PUT /:id` by a non-admin (even the author) is 403 when `approvalChanges(prev,
  next)` reports a removed gate or changed approvers / mode / minApprovals / criteria /
  requiredArtifacts / decision routing. Adding gates and other edits stay allowed. The editor locks
  saved gates for non-admins (`lockedApprovalIds`).

## REST (`/api/workflows`)

`GET /` · `POST /` (`{name, description?, projectId?, graph? | templateId?}`) · `GET /templates` ·
`POST /validate` · `GET /catalog` (agents, members, actions for the editor) · `GET /approvals/pending` ·
`GET /runs?workflowId&taskId&status(=active)&limit&before` · `GET /runs/:runId` (run + graph + approvals + artifacts) ·
`POST /runs/:runId/approvals/:nodeId` (`{decision, comment?}`) · `POST /runs/:runId/steps/:nodeId/complete` ·
`POST /runs/:runId/cancel` · `POST /runs/:runId/retry` · `POST /runs/:runId/artifacts` ·
`GET /tasks?projectId` · `GET /tasks/:taskId` · `GET /:id` (+ versions, issues) · `GET /:id/versions/:v` ·
`PUT /:id` (graph change ⇒ new version) · `POST /:id/duplicate` · `DELETE /:id` (archive) · `POST /:id/runs`.

## Service & events

`WorkflowsService`: `startRun`, `approveGate`, `getRun` (+ merged: `cancelRun`, `getDefinition`,
`getDefinitionBySlug`, `listRuns`). Events: `workflow.run.updated` (topic + org), `workflow.step.updated`
(topic), `workflow.approval.requested|decided`, plus `workflow.definition.changed` (org) and
`workflow.artifact.created` (topic). Topic authorizer `workflow.run` = member of the run's org.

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
