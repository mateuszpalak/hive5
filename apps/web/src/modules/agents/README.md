# Web module: `agents`

**Owner:** the `agents` module agent. `module.tsx` (currently a stub) default-exports
`defineWebModule({ id: 'agents', routes, navItems, settingsSections, Provider, Background })`
and is auto-registered by `import.meta.glob('./modules/*/module.tsx')`.

- UI kit: `@/ui` (Button, Input, Dialog, Menu, Avatar, Badge, StatusDot, Tabs, Markdown, EmptyState, toast …).
- Shell API: `@/shell` (`useSession`, `api`, `useWsEvent`, `useWsTopic`, `usePresence`, `useTyping`,
  `SidebarHeading/SidebarItem`, `platform`).
- Native features ONLY via `platform` (`openExternal`, `notify`, `setBadge` …), never import `@tauri-apps/*`.
- Query keys start with `['agents', …]`. UI copy follows the language rule in `AGENTS.md` §2. Must work at phone width.
- Scope & server contract: `apps/server/src/modules/agents/README.md`.
- PLQ-635 (`provides.ts`): moved here from the shell and provided through `@/shell` (`WebModule.provides`): `useAgentList`, `useProviderConnected`, `openNewAgent`, `agentTeamTemplate`; the onboarding facts "Claude connected" and "agents" (`onboardingFacts`). The catalog agent install uses the marketplace's `InstallDialog` from `@/shell`.
- PLQ-951 (`safety/`, D214): the agent safety wizard. It writes the organization's gate rules through the workflows API (`@hive/contracts` schemas), sends back the rules it does not show, and refreshes the query key `['workflows', 'gate-rules', orgId]`.

v3 (PLAN §15.1): agent form section "Safeguards" (who can call me + allowlist, guard hooks),
agent page: "Turn off / Turn on" (`!off` / `!on`), card "Usage and cost" (per day, per run; owner and
admins).

Run page (PLQ-940, D200, D206): `run/RunHeader.tsx`, the tabs, `run/NextStep.tsx` (what needs a person now); the tabs are
"Work" (`run/RunWork.tsx`: the first message, activity rows with live `agent.activity.row`, plans,
the answer, approvals; a step with a tool call opens to its input and result, `ToolData.tsx`, shared with the chat
work block, PLQ-997) and "Changes" (`review/`), `run/RunMessage.tsx` (the only message field) and
`run/RunDetails.tsx` (folded: device, sandbox, network, autonomy, usage, "Started by", the raw log,
the full prompt). `run/use-run-view.ts` maps `?view=` and the old hashes to a place on the page.

Run page live events (PLQ-824, `run/live-events.ts`): `agent.run.event` messages are buffered and
applied at most every 80 ms (a timer, so hidden tabs keep up), consecutive `text_delta` events become
one, and `status`, `approval_request` and `done` apply at once. Events received before a refetch
starts are dropped when it lands, later ones stay; every run has its own buffer.

"Add an instruction" (PLQ-613, D67, `continue-run.tsx`): after a
run ends, the message field of the run page sends it and says what the server says it will be (`GET /api/agents/runs/:id/continue`: same
session / new session with context / "Revise"), "Start fresh" for the payer and "Runs outside the
workflow" for a workflow step; the new run opens after sending. A same-session continuation whose
device never came online offers "Start fresh on another device" (`fresh: true` on the source run).
The chat work block (channels, not DMs) and the task's agent runs (link with `#continue`) lead to it.
On the run page the field looks and behaves like the chat composer (D70, `ComposerField` from
`@/ui`): one rounded field in the page column, an auto-growing textarea, the round send button inside
it (honey with text, muted when empty), Enter sends and Shift+Enter adds a line. The chat work block
keeps its one-row compact form.

The agent page has no project pickers of its own: "Delegate a task" starts the run in the project
chosen in the top bar (a read-only "Project: <name>" / "No project" line under the prompt; "All
projects" in the top bar = a run without a project), the network line uses that project's override,
and "Work history" lists the runs of that project (all runs with "All projects").

The overview (PLQ-916, D183): `useAgentWork` reads `GET /api/agents/work`, `at-work.ts` groups it
(waiting, working, stuck; mine first, then the longest running), `AgentsAtWork.tsx` draws it above
the catalog (`AgentGroups.tsx`). It has no polling: `useWorkRealtime` in `Realtime.tsx` joins a burst
of WebSocket events into one refresh and reads again after a reconnection. Do not show
`agent.status` on the catalog cards: it covers private work too.
