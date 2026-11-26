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
- Recovery (`onReady`): running steps of a dead process are re-queued as new attempts; agent steps whose
  agent run already succeeded take its result; open gates stay open.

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

Tests: `planner.test.ts`, `expression.test.ts` (pure) and `engine.test.ts` (real Postgres, fake
services from `test-fakes.ts`, incl. a restart/recovery test).
