# catalog/workflows: the `workflow.json` format

A workflow is a graph of nodes with approval gates (PLAN §8). The `workflow.json` file uses a
React Flow style format (`type` + `data`), so the editor and the live view can load it without conversion.

```jsonc
{
  "schemaVersion": 1,
  "nodes": [
    { "id": "start", "type": "start", "position": { "x": 300, "y": 0 }, "data": { "label": "Start" } },
    { "id": "plan", "type": "agent", "position": { "x": 300, "y": 110 },
      "data": { "label": "Plan", "agentSlug": "tech-planner", "instruction": "Plan {{task.title}}" } },
    { "id": "gate", "type": "approval", "position": { "x": 300, "y": 220 },
      "data": { "label": "Plan approval", "approvers": "project_admins", "criteria": "…" } },
    { "id": "end", "type": "end", "position": { "x": 300, "y": 330 }, "data": { "label": "End" } }
  ],
  "edges": [
    { "id": "e1", "source": "start", "target": "plan" },
    { "id": "e2", "source": "plan", "target": "gate" },
    { "id": "e3", "source": "gate", "target": "end", "condition": "approved" },
    { "id": "e4", "source": "gate", "target": "plan", "condition": "rejected", "label": "Needs changes" }
  ]
}
```

Validation: `workflowFileSchema` in `apps/server/src/modules/marketplace/formats.ts` (exactly one
`start`, at least one `end`, unique ids, edges to existing nodes, every node
reachable from the start, every node except `end` has an outgoing edge).

## Nodes (`type` → `data`)

Every node has `data.label` (the name on the diagram). The other fields:

| type | data | meaning |
|---|---|---|
| `start` | `inputs?: [{ key, label, required }]` | run inputs, available as `{{inputs.<key>}}` |
| `end` | `outcome?: "succeeded" \| "failed" \| "cancelled"` (default succeeded) | end of the run |
| `agent` | `agentSlug`, `instruction` (with `{{variables}}`), `artifact?: { key, type, title }`, `workspace?: "none" \| "task_worktree"`, `timeoutMinutes?`, `evidence?` | an agent turn; the result saved as a knowledge artifact `{{artifacts.<key>}}` |
| `approval` | `approvers: "project_admins" \| "org_admins" \| "task_assignee" \| "workflow_starter" \| userId[]`, `minApprovals?` (1), `criteria`, `requiredArtifacts?: string[]`, `evidence?` | gate: the run waits (status blocked) for Approve/Reject with a comment |
| `condition` | `expression` | a true/false branch |
| `action` | `action: "<app>.<action>"` (e.g. `github.comment`, `linear.update`, `sentry.resolve`), `params` (with `{{variables}}`) | an action of an installed app (`services.marketplace.runAppAction`) |
| `human_task` | `assignee: "task_assignee" \| "workflow_starter" \| "project_admins" \| userId`, `instruction` | a task for a person; the run waits until it is marked as done |

`evidence: { "criteria": "<document>" }` turns on the evidence pack (D185): on the `agent` step that checks the
result, Hive5 gives the agent the acceptance criteria of that document and records its answer for each; on
an `approval` step the gate opens with the pack. The document is the artifact key an earlier step writes and an
earlier gate requires. Criteria are lines such as `- **AC-1**: text`, optionally ending with `(CI: check name)`
or `(Device: command name)`, a command an admin named in the project environment (D239).

A gate that requires an artifact of type `prd` opens with a review of that document: its open questions
(`- **Q-1**: text`, an indented `Why:` line and indented options, one marked `(suggested)`), what changed since
the last decision, and its criteria. The answers are part of the decision comment, `{{approvals.<gate>.comment}}`,
so give that comment to the next step.

The `data` fields are the same fields as `config` in `WorkflowNode` from `@hive/contracts`
(`type` → `kind`, `data.label` → `label`, the rest of `data` → `config`). Conversion:
`toWorkflowGraph()` in `formats.ts`, available to other modules as
`services.marketplace.getWorkflowGraph({ orgId, slug })`.

## Edges

`{ id, source, target, condition?, label? }`:

- from a `condition` node: `condition` **must** be `"true"` or `"false"`;
- from an `approval` node: `"approved"` (the default when missing) or `"rejected"`: a rejection usually
  goes back to the node that has to fix the artifact;
- from other nodes: an optional expression over the run context (empty = always).

## Variables and expressions

`{{path}}` templates in `instruction`, `params`, `title`:

| variable | meaning |
|---|---|
| `task.*` | the run's task (`title`, `description`, `number`, `context.conversation.transcript`, empty when the person who starts the run may not read the conversation, …) |
| `project.*` | the project (`name`, `slug`, `settings.githubRepo`, …) |
| `inputs.<key>` | inputs from the `start` node / the start context |
| `artifacts.<key>` | the content of an artifact saved by an agent node |
| `nodes.<id>.output.result` | the node's full reply (text) |
| `nodes.<id>.output.<field>` | fields from the ```json block the agent ends its reply with (e.g. `verdict`, `passed`, `prUrl`, `actionable`) |
| `approvals.<id>.comment` / `.decision` | the last decision on the gate (e.g. the rejection reason) |
| `context.*` | any context passed when the run was started |

A missing variable renders as empty text. Expressions in `condition`/edges:
`<path> <op> <literal>` with the operators `== != > < >= <=`, joined with `&&`, `||`, negation `!`;
literals: numbers, `true`/`false`/`null`, quoted strings. Example:
`nodes.review.output.verdict == "approve" && nodes.tests.output.passed == true`.

## Agent conventions in workflows

Starter skills end their reply with a JSON block the engine reads fields from:
`review-checklist` → `verdict`, `securityRisk`; `test-strategy` → `passed`, `criteria`, `risks`;
`incremental-implementation` → `prUrl`, `testsPassed`; `bug-triage` → `severity`, `actionable`.

## Workflows in the catalog

- **feature-delivery**: requirements (PRD) → [gate] → plan → [gate] → implementation → code review → tests → [gate with an evidence pack] → deploy.
- **bugfix-sentry**: triage and RCA → (noise = end) → fix with a regression test → review → QA → [gate] → deploy.
- **code-review-pr**: review → (security risk → [gate]) → `github.comment`.
