# Web module: `workflows`

Routes: `/workflows` (tabs Definitions / Runs / Work streams / To approve / Results,
`?tab=runs|streams|approvals|results`),
`/workflows/$workflowId` (visual editor, `?launch=1&taskId=<id>` opens the run launcher; use it to
start a workflow from a task), `/workflows/runs/$runId` (run page: overview and diagram), `/workflows/streams/$streamId` (a work stream). Editor and run view are
lazy chunks (React Flow). Nav badge = pending approvals for me.

- `api.ts`: TanStack Query hooks (`['workflows', …]` keys), `useRunDetail` patches the cache from
  WS topic `workflow.run:<id>`; `useWorkflowsRealtime` (Background) refreshes lists.
- `ResultsTab.tsx` (lazy), `results-logic.ts`, `results.messages.ts`: factory results (PLQ-918, D186), each number with its
  definition and the pull requests and runs behind it.
- `streams/` (PLQ-917, D191): the list, and the page of one stream: `ApprovalBox.tsx` (who pays, limits; approves the version on
  the screen), `TaskRow.tsx`, `PlanDialogs.tsx`. Server state only; `workflow.stream.changed` refreshes it.
- `graph-utils.ts`: graph ↔ React Flow conversion, run statuses/edge visuals (unit tested).
- `WorkflowEditor.tsx` + `ConfigPanel.tsx`: palette, connect handles, per-kind side panel (bottom
  sheet on phones), live server validation, versions restore, Ctrl+S. "Unsaved" compares the editor
  graph with the stored one passed through the same round trip (`savedGraphSignature`), so opening
  and leaving without edits is clean (PLQ-675).
- `RunPage.tsx` (D179): the run bar, the facts line and two views. **Overview** (`run/RunOverview.tsx`):
  `RunNow` (headline, progress, the one open item from `run-attention.ts` rendered by `StepDetails`,
  the other items as rows), the result with `RunArtifacts`, `StepList`, agent decisions, run data.
  **Diagram** (`?view=diagram`, `run/RunDiagram.tsx`): `RunGraph` with the step panel;
  `run-edge-routes.ts` gives loops and long forward edges their lanes. Without `view`, `?gate=<nodeId>`
  lands on Overview. Mount `GateActions` only once per page: its shortcuts listen on the window.
- `evidence/` (D185): `EvidencePackView`, the first part of `GateDecisionCard` on a gate with the
  `evidence` setting (inside its section, so the sticky decision buttons stay in view): criteria, changes (slot `workflow.run.changes`, filled by the agents module), risks.
- `pull-request/` (D188): `PullRequests` (`source`: a run or a task) is on the run page and, as `TaskPullRequests`, in the
  `task.panel` slot. It brings its own data and dialog, so it can move as one piece.
- `deploy-check/` (D193): `DeployChecks` (`source`: a run or a task) below it, `TaskDeployChecks` in `task.panel` and
  `ProjectDeployCheck` (the switch) in `project.settings.integrations`. `DeployRegressionDetailsSlot` is the same card without buttons in
  `dashboard.decision.details` (D190).
- `task/` (D192): `TaskProgressTop` (slot `task.top`), `TaskStageChip` (slot `task.card`) and `TaskStageBar` (slot `task.card.edge`, D207; one shared request per project for both) and `TaskResult`
  (slot `task.panel`). The server decides the stage; the web only names it.
- Where later parts of the run page belong: an action on the result in `RunNow`.

v3 (PLAN §15.1 p.3a, 3b, 12): `GateRulesCard.tsx` (rules card on the gate in the run view: each
requirement with state and source, criteria checkboxes, CI refresh, agent opinions that never count),
`GateRulesSettings.tsx` (Settings → Gate rules, admins: org / project defaults), the gate rules
section of the approval node editor (`ConfigPanel.tsx`), run provenance in the run header and list
(`ProvenanceInline`), pure helpers in `gate-logic.ts`.

PLQ-528, draft from a description: "Describe workflow" (`DescribeWorkflowDialog.tsx`) calls `POST /api/workflows/draft` (cancellable with an
`AbortSignal`) and opens `/workflows/draft`: the same editor with the draft as an **unsaved** graph.
The draft lives only in memory (`draft.ts` `draftStore`); nothing reaches the server until Save
(`POST /api/workflows`), and leaving inside the app asks first (`useBlocker`). `DraftPanel.tsx` shows
the summary, assumptions, unknowns (warning chips), the suggested trigger as text (no automation is
created), validation issues linked to their nodes and "Change something" (a refinement with the
current graph as `previous`; nodes that stay keep their position). Gates a refinement removed or
changed add up (`mergeGateChanges`), are marked on the node and listed again before saving.

PLQ-561 (D57) part 5:
the **Decision point** node (palette, neutral chip: advisory, never a gate; inspector `DecisionForm`
with question, recommending agent and context; its outgoing connections are its options and their
panel asks for the option name, not a condition), `DecisionBox.tsx` on the run page (options with the
agent's recommendation as a chip, never preselected; "Waiting for your choice" lets the run principal
or an admin choose; an agent's pick says "chose … (recommended); it can be changed", never
"approved"), and `LongFlowSettings.tsx`: the workflow's "Decide and report" default (toolbar button,
author or admin), the same fields in the run launcher (pre-filled from the default, can be switched
off for one run; `startLongFlow` sends nothing when the default is kept) and the "Decides on its own"
chip (`tone="warning"`, never amber) in the editor and the run header.

Design v2 list (PLQ-710, D113): `/workflows` puts Describe workflow and New workflow in the top bar; Definitions are
hairline rows (`WorkflowRow`: icon tile, name, mono version, an "N active" chip, runs and description, step chips
by kind, Run and "…"); Runs and To approve use the same hairline lists, and To approve still only links to the run page
("Open and decide", D17). The tabs of the page show the number of definitions and the active runs.
