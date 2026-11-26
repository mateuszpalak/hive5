# Web module: `workflows`

Routes: `/workflows` (tabs Definicje / Przebiegi / Do zatwierdzenia, `?tab=runs|approvals`),
`/workflows/$workflowId` (visual editor, `?launch=1&taskId=<id>` opens the run launcher — use it to
start a workflow from a task), `/workflows/runs/$runId` (live run diagram). Editor and run view are
lazy chunks (React Flow). Nav badge = pending approvals for me.

- `api.ts` — TanStack Query hooks (`['workflows', …]` keys), `useRunDetail` patches the cache from
  WS topic `workflow.run:<id>`; `useWorkflowsRealtime` (Background) refreshes lists.
- `graph-utils.ts` — graph ↔ React Flow conversion, run statuses/edge visuals (unit tested).
- `WorkflowEditor.tsx` + `ConfigPanel.tsx` — palette, connect handles, per-kind side panel (bottom
  sheet on phones), live server validation, versions restore, Ctrl+S.
- `RunPage.tsx` — coloured node states (pending/running/blocked/succeeded/failed/skipped), animated
  edges into running steps, step log/output/input, attempts, Approve/Reject with comment, human task
  completion, artifacts, cancel/retry.

v3 (PLAN §15.1 p.3a, 3b, 12): `GateRulesCard.tsx` (rules card on the gate in the run view: each
requirement with state and source, criteria checkboxes, CI refresh, agent opinions that never count),
`GateRulesSettings.tsx` (Ustawienia → Reguły bramek, admins: org / project defaults), the gate rules
section of the approval node editor (`ConfigPanel.tsx`), run provenance in the run header and list
(`ProvenanceInline`), pure helpers in `gate-logic.ts`.
