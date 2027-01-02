# Decision map

Which files implement which owner decision (`docs/decisions.md`). Generated once by PLQ-644 (D91)
from the code comments that cited a decision before comments were removed; the comments themselves
are in the git history of that change. Keep it current by hand: when a change implements or moves
a decision, add or move the path here.

## D5: Agent safeguards: an agent never replaces a required human approval

- `apps/server/src/modules/agents/`: `approvals.ts`, `autonomy.ts`, `limit-routes.ts`, `permission-rules.ts`, `refuse-and-continue.ts`
- `apps/server/src/modules/agents/test/`: `approval-audience.test.ts`, `refuse-and-continue.test.ts`
- `apps/server/src/modules/automations/`: `engine.ts`, `run-where.test.ts`
- `apps/server/src/modules/workspace-tools/`: `orca-handoff.ts`
- `apps/server/src/modules/workflows/`: `decide-and-report.test.ts`, `draft.ts`, `engine.ts`, `executors.ts`, `routes.ts`, `run-where.test.ts`
- `crates/hive5-core/src/workspace/`: `orca_handoff.rs`
- `packages/contracts/src/`: `agent-decisions.ts`, `agent-network.ts`, `tool-refusals.ts`, `workflow-draft.ts`

## D7: Workflow gates are decided only on their run page

- `apps/server/src/modules/workflows/`: `draft.ts`, `engine.ts`, `graph.ts`, `revision.ts`, `routes.ts`
- `packages/contracts/src/`: `agent-decisions.ts`, `workflow-draft.ts`, `workflows.ts`

## D9: Shared agent, the caller pays; no silent fallback

- `apps/server/src/modules/agents/`: `access.ts`, `continue-run.ts`, `decision-changes.ts`, `diff-comments.ts`, `flow-budget.ts`, `index.ts`, `providers.ts`, `refuse-and-continue.ts`, `reviews.ts`, `runner-choice.ts`, `runner.ts`
- `apps/server/src/modules/agents/test/`: `active-runs.test.ts`, `device-routing.test.ts`, `refuse-and-continue.test.ts`
- `apps/server/src/modules/runners/`: `service.ts`
- `apps/server/src/modules/workspace-tools/`: `orca-handoff.ts`
- `apps/server/src/modules/team/`: `modules-off.test.ts`, `service.ts`
- `apps/server/src/modules/workflows/`: `draft.test.ts`, `draft.ts`, `engine.test.ts`, `engine.ts`, `long-flow.ts`, `multi-review.ts`, `revision.test.ts`, `revision.ts`, `routes.ts`, `run-context.ts`, `step-executors.ts`, `step-executors-migration.test.ts`
- `apps/web/src/modules/agents/`: `AgentForm.tsx`, `agent-decisions.tsx`, `continue-run.tsx`, `start-flow.tsx`
- `apps/web/src/modules/agents/agent/`: `WorkHistory.tsx`
- `apps/web/src/modules/agents/run/`: `RunHeaderParts.tsx`
- `apps/web/src/modules/chat/components/`: `MessageItem.tsx`
- `apps/web/src/modules/chat/components/message/`: `payer.tsx` (PLQ-706: the "agent can't run" card says agents never run on someone else's account by themselves)
- `apps/web/src/modules/workflows/`: `DescribeWorkflowDialog.tsx`, `RunPage.tsx`
- `crates/hive5-core/src/workspace/`: `orca_handoff.rs`
- `packages/contracts/src/`: `agent-decisions.ts`, `api-responses.ts`, `code-review.ts`, `run-continue.ts`, `run-runner.ts`, `run-where.ts`, `runner-protocol.ts`, `tool-refusals.ts`, `workflow-draft.ts`, `workflows.ts`
- `packages/contracts/src/services/`: `workflows.ts`
- `scripts/`: `e2e-smoke.ts`

## D10: Agent memory: new entries shared, old ones private to the owner

- `apps/server/src/modules/agents/`: `tools.ts`
- `apps/server/src/modules/agents/test/`: `v3.test.ts`

## D11: DM privacy: admins see usage and cost, never content

- `apps/server/src/modules/agents/`: `access.ts`, `continue-run.ts`, `conversation-erase.ts`, `decide-and-report.ts`, `decision-changes.ts`, `decision-report.ts`, `refuse-and-continue.ts`, `reviews.ts`, `routes.ts`, `run-shares.ts`, `runner.ts`
- `apps/server/src/modules/agents/test/`: `approval-audience.test.ts`, `conversation-delete.test.ts`, `decision-inbox.test.ts`, `diff-comments.test.ts`, `private-retention.test.ts`, `refuse-and-continue.test.ts`, `reviews.test.ts`, `run-shares.test.ts`
- `apps/server/src/modules/chat/`: `conversations.ts`
- `apps/server/src/modules/chat/service/`: `audience-cache.ts`
- `apps/server/src/modules/runners/`: `hub.ts`
- `apps/web/src/modules/agents/`: `agent-decisions.tsx`, `run-share.tsx`
- `apps/web/src/modules/chat/panel/`: `ConversationMembers.tsx`
- `apps/web/src/modules/runners/`: `DevicesPanel.tsx`
- `crates/hive5-core/src/`: `protocol.rs`
- `crates/hive5-core/src/runner/`: `outbox.rs`
- `crates/hive5-core/src/runner/client/`: `cleanup.rs`, `jobs.rs`
- `crates/hive5-core/tests/`: `runner.rs`
- `packages/contracts/src/`: `agent-decisions.ts`, `core-contract.ts`, `run-shares.ts`, `runner-jobs.ts`, `runner-protocol.ts`
- `packages/contracts/src/services/`: `agents.ts`

## D12: herdr integration, opt-in per device, both directions

- `apps/server/src/modules/workspace-tools/test/`: `herdr-experimental.test.ts`, `orca.test.ts`
- `apps/web/src/modules/workspace-tools/`: `DeviceSessionsSlot.tsx`
- `crates/hive5-core/src/workspace/`: `mod.rs`
- `packages/contracts/src/`: `devices.ts`, `features.ts`

## D14: A mentioned agent answers a DM as a guest; DM membership is identity

- `apps/server/src/modules/chat/`: `conversations.ts`
- `apps/web/src/modules/chat/`: `ChannelView.tsx`, `format.ts`
- `apps/web/src/modules/chat/channel/`: `channel-view-model.ts`
- `apps/web/src/modules/chat/panel/`: `ConversationMembers.tsx`

## D15: Design: state in a chip, amber only for "waiting on a person", three control heights

- `apps/server/src/modules/agents/`: `decision-report.ts`
- `apps/server/src/modules/agents/test/`: `decision-inbox.test.ts`
- `apps/server/src/modules/dashboard/`: `inbox-sources.ts`
- `apps/server/src/modules/workflows/`: `run-where.test.ts`
- `apps/web/src/app/`: `DeviceWait.tsx`
- `apps/web/src/app/first-run/`: `LocalStep.tsx`
- `apps/web/src/app/review-findings/`: `ReviewFindingsPanel.tsx`
- `apps/web/src/modules/agents/`: `ActivityView.tsx`, `AgentPage.tsx`, `RunPage.tsx`, `RunWhere.tsx`, `agent-decisions.tsx`, `network.tsx`
- `apps/web/src/modules/automations/`: `AutomationDetail.tsx`, `AutomationEditor.tsx`
- `apps/web/src/modules/canvas/`: `ChannelCanvas.tsx`
- `apps/web/src/modules/dashboard/`: `AgentsWidget.tsx`, `CountersWidget.tsx`, `DecisionsWidget.tsx`, `InboxView.tsx`, `LocalSessions.tsx`
- `apps/web/src/modules/knowledge/`: `SemanticSettingsPanel.tsx`
- `apps/web/src/modules/marketplace/`: `ContentView.tsx`, `MarketplacePage.tsx`
- `apps/web/src/modules/runners/`: `ProviderLogin.tsx`
- `apps/web/src/modules/workspace-tools/`: `OrcaHandoffPanel.tsx`, `herdr-live.ts`
- `apps/web/src/modules/workflows/`: `LongFlowSettings.tsx`, `RunPage.tsx`, `RunPrivate.tsx`, `RunsList.tsx`, `meta.ts`, `run-status-badge.test.tsx`
- `apps/web/src/ui/`: `AvatarStack.tsx`
- `packages/contracts/src/`: `run-where.ts`, `workflows.ts`

## D16: Lessons: owner → shared, anyone else → suggestion

- `apps/server/src/modules/agents/`: `tools.ts`
- `apps/server/src/modules/agents/test/`: `v3.test.ts`
- `packages/contracts/src/`: `agent-decisions.ts`

## D17: Tool approvals in chat: who decides, what others see, hold-to-confirm

- `apps/server/src/modules/agents/`: `approvals.ts`
- `apps/server/src/modules/agents/test/`: `approval-audience.test.ts`
- `apps/server/src/modules/workflows/`: `draft.ts`
- `packages/contracts/src/`: `agent-decisions.ts`, `workflow-draft.ts`

## D18: Channel router without @mention is opt-in, off by default

- `crates/hive5-core/src/`: `judge.rs`

## D19: Limit pause at 95 % and the agent chain brake

- `apps/server/src/modules/agents/`: `decision-report.ts`, `flow-budget.ts`, `window-share.ts`
- `apps/server/src/modules/agents/test/`: `flow-budget.test.ts`
- `apps/web/src/app/`: `DecideAndReport.tsx`
- `apps/web/src/modules/agents/`: `flow-budget.tsx`
- `packages/contracts/src/`: `agent-decisions.ts`
- `packages/contracts/src/services/`: `agents.ts`

## D23: Desktop updates are served through the Hive5 server proxy

- `.github/workflows/`: `release.yml`
- `apps/desktop/src-tauri/src/`: `updates.rs`
- `apps/web/src/platform/`: `index.ts`

## D24: Closed error codes on the wire (HTTP API and Hive5 Core)

- `apps/server/src/modules/tailscale/`: `integration.ts`, `routes.ts`
- `apps/server/src/modules/workflows/`: `draft.ts`

## D25: "Always allow…": permission rules from a tool approval

- `apps/server/src/modules/agents/`: `autonomy.ts`, `stop-rules.ts`
- `packages/contracts/src/`: `autonomy.ts`
- `scripts/`: `e2e-smoke.ts`

## D27: Typed Tauri commands; no generic daemon passthrough from the webview

- `apps/desktop/src-tauri/src/`: `vps.rs`

## D28: Agent results are reviewed by version; commit only after acceptance

- `apps/server/src/modules/agents/`: `continue-run.ts`, `decide-and-report.ts`, `decision-changes.ts`, `repo.ts`, `reviews.ts`, `runner.ts`
- `apps/server/src/modules/agents/test/`: `device-reviews.test.ts`, `diff-comments.test.ts`
- `apps/web/src/app/review-findings/`: `ReviewFindingsPanel.tsx`
- `apps/web/src/modules/agents/`: `continue-run.tsx`
- `apps/web/src/modules/agents/review/`: `CodeReview.tsx`, `ResultReviewPanel.tsx`, `code-review.test.tsx`
- `apps/web/src/modules/workflows/`: `RunPage.tsx`
- `crates/hive5-core/src/`: `review_git.rs`
- `crates/hive5-core/src/runner/client/`: `jobs.rs`, `server.rs`
- `packages/contracts/src/`: `agent-decisions.ts`, `code-review-view.ts`, `device-review.ts`, `diff-comments.ts`, `result-review.ts`, `run-continue.ts`, `runs.ts`

## D29: Codex is the second agent provider, driven by `codex app-server`

- `apps/server/src/modules/agents/`: `chain-brake.ts`

## D30: Decision requests and scoped decision tokens

- `apps/server/src/modules/agents/`: `decision-changes.ts`
- `scripts/`: `e2e-smoke.ts`

## D31: Restarts wait for "Continue"; Claude Code CLI conversations are imported read-only

- `packages/contracts/src/`: `agent-decisions.ts`

## D32: Autonomy levels Ask / Auto / Full with scoped overrides; stops always win

- `apps/server/src/modules/agents/`: `autonomy.ts`
- `apps/web/src/modules/agents/`: `agent-decisions.tsx`
- `packages/contracts/src/`: `agent-decisions.ts`, `autonomy.ts`
- `scripts/`: `e2e-smoke.ts`

## D33: Stop rules: dangerous commands always wait for a person

- `apps/server/src/modules/agents/`: `refuse-and-continue.ts`
- `crates/hive5-core/src/agent/`: `codex.rs`
- `packages/contracts/src/`: `agent-decisions.ts`, `tool-refusals.ts`
- `plugins/codex/0.1.0/`: `session.ts`
- `scripts/`: `e2e-smoke.ts`

## D34: Line comments reach the agent through the composer

- `packages/contracts/src/`: `agent-decisions.ts`

## D35: "Plan first": read-only until a person approves the plan

- `apps/server/src/modules/agents/`: `dashboard.ts`, `decision-changes.ts`, `decision-report.ts`, `plan-routes.ts`, `plan-tools.ts`, `plans.ts`
- `apps/server/src/modules/agents/test/`: `plan-first.test.ts`
- `apps/web/src/app/`: `DecideAndReport.tsx`
- `apps/web/src/modules/agents/`: `plan-first.tsx`
- `packages/contracts/src/`: `agent-decisions.ts`, `permission-rules.ts`, `plan-first.ts`
- `scripts/`: `e2e-smoke.ts`

## D36: Project model: project = product, boards = streams of work, 0..N repositories

- `apps/server/src/core/`: `identity.ts`, `project-repos.ts`
- `apps/server/src/modules/agents/`: `permission-rules.ts`, `prompt.ts`, `repo-routing.ts`, `runner.ts`, `tools.ts`, `types.ts`, `workspace.ts`, `worktree-cleanup.ts`
- `apps/server/src/modules/agents/test/`: `permission-rules-repo.test.ts`, `repo-routing.test.ts`
- `apps/server/src/modules/apps/`: `mapping.ts`
- `apps/server/src/modules/automations/`: `engine.ts`, `service.ts`
- `apps/server/src/modules/chat/`: `actions.ts`, `routes.ts`
- `apps/server/src/modules/knowledge/`: `index.ts`, `routes.ts`
- `apps/server/src/modules/knowledge/code/`: `code.test.ts`, `git.ts`, `index.ts`
- `apps/server/src/modules/runners/test/`: `runners-repo-paths.test.ts`
- `apps/server/src/modules/tasks/`: `board.ts`, `boards.test.ts`, `linear-bridge.ts`, `linear-routing.ts`, `linear.test.ts`, `repos.test.ts`, `service.ts`
- `apps/server/src/modules/workflows/`: `gate-rules.ts`, `gates.ts`, `types.ts`
- `apps/server/test/`: `code-index-per-repo-migration.test.ts`, `dashboard-project-migration.test.ts`, `linear-boards-migration.test.ts`, `permission-rules-repo-migration.test.ts`, `project-repos.test.ts`, `repo-sentry-migration.test.ts`
- `apps/web/src/app/`: `EditProjectDialog.tsx`, `PickProjectState.tsx`, `ProjectRepos.tsx`, `project-repos.ts`, `project-scope.tsx`, `use-project-repos.ts`
- `apps/web/src/modules/agents/`: `AgentPage.tsx`, `composer-context.tsx`, `permission-rules.tsx`
- `apps/web/src/modules/automations/`: `IntegrationsPanel.tsx`
- `apps/web/src/modules/chat/`: `types.ts`
- `apps/web/src/modules/chat/dialogs/`: `CreateTaskDialog.tsx`, `task-board.ts`
- `apps/web/src/modules/knowledge/`: `RulesPage.tsx`
- `apps/web/src/modules/runners/`: `ThisDevice.tsx`, `api.ts`, `repo-paths.ts`
- `apps/web/src/modules/tasks/`: `Sidebar.tsx`, `TaskDrawer.tsx`, `TasksPage.tsx`, `api.ts`, `boards.tsx`, `dialogs.tsx`, `logic.ts`, `module.tsx`, `project-context.test.tsx`, `repos.tsx`, `types.ts`, `view.ts`
- `crates/hive5-core/src/runner/`: `mod.rs`
- `crates/hive5-core/src/runner/client/`: `jobs.rs`
- `crates/hive5-core/tests/`: `runner.rs`
- `packages/contracts/src/`: `core.ts`, `dashboard.ts`, `events.ts`, `gates.ts`, `modules.ts`, `permission-rules.ts`, `projects.ts`, `repo-routing.ts`, `runner-jobs.ts`, `runs.ts`, `search.ts`, `server-contract.ts`, `tasks.ts`, `user-settings.ts`, `worktree-cleanup.ts`
- `packages/contracts/src/services/`: `tasks.ts`
- `packages/hive5-core-client/src/`: `protocol.ts`
- `plugins/linear/0.1.0/`: `mapping.ts`

## D38: herdr sessions are interactive in Hive5: live view and the owner's typing

- `apps/server/src/modules/workspace-tools/`: `live.ts`
- `apps/server/src/modules/workspace-tools/`: `routes.ts`
- `apps/server/src/modules/workspace-tools/test/`: `herdr-live-lease.test.ts`, `herdr-live.test.ts`, `orca.test.ts`, `rex.test.ts`
- `apps/web/src/modules/workspace-tools/`: `HerdrLiveView.tsx`, `OrcaPreviewPage.tsx`, `RexSessionPage.tsx`, `herdr-live.ts`, `tools.ts`
- `crates/hive5-core/src/daemon/`: `attach.rs`, `mod.rs`
- `crates/hive5-core/src/workspace/`: `herdr_live.rs`, `orca.rs`, `orca_live.rs`, `rex.rs`
- `crates/hive5-core/tests/`: `herdr.rs`, `orca.rs`, `runner.rs`
- `packages/contracts/src/`: `local-sessions.ts`, `server-contract.ts`
- `packages/hive5-core-client/src/`: `protocol.ts`

## D40: The chain brake's 15 % rule counts the window of the agent's provider

- `apps/server/src/modules/agents/`: `flow-budget.ts`, `window-share.ts`
- `packages/contracts/src/`: `agent-decisions.ts`

## D41: Org invites from Settings; removed members stay out

- `apps/server/src/core/auth/`: `routes.ts`

## D42: The app speaks English and Polish; English is the base and default

- `apps/desktop/src-tauri/src/`: `error.rs`, `i18n.rs`
- `apps/server/src/`: `sdk.ts`
- `apps/server/src/core/`: `errors.ts`, `identity.ts`
- `apps/server/src/modules/agents/`: `activity.ts`, `chain-brake.ts`, `flow-budget.ts`, `learning.ts`, `prompt.ts`, `runner.ts`, `worktree-cleanup.ts`
- `apps/server/src/modules/automations/`: `engine.ts`
- `apps/server/src/modules/chat/`: `actions.ts`, `dashboard.ts`, `reminders.ts`, `service.ts`
- `apps/server/src/modules/dashboard/`: `locale.ts`
- `apps/server/src/modules/tasks/`: `board.ts`, `index.ts`, `service.ts`
- `apps/server/src/modules/team/`: `index.ts`, `service.ts`, `team.test.ts`
- `apps/server/src/modules/workflows/`: `dashboard.ts`, `engine.ts`, `executors.ts`
- `apps/server/test/`: `cards-i18n.test.ts`, `server-messages.test.ts`
- `apps/web/src/`: `shell.ts`
- `apps/web/src/lib/`: `api-errors.test.ts`, `api-errors.ts`, `api.ts`, `query.ts`, `server.messages.ts`
- `apps/web/src/modules/agents/`: `format.ts`
- `apps/web/src/platform/`: `index.ts`
- `packages/contracts/src/`: `agents-v3.ts`, `api.ts`, `dashboard.ts`, `inbox.ts`, `server-messages.en.ts`, `server-messages.pl.ts`, `server-messages.ts`

## D44: One left sidebar: named sections with the active section's sub-items nested below, collapsible to icons

- `apps/web/src/`: `module-api.ts`
- `apps/web/src/app/`: `Shell.tsx`, `shell/menu-views.tsx`

## D45: Polish: an agent is not a person, the plural is "agenty"

- `apps/landing/src/i18n/`: `pl.ts`

## D46: The herdr integration is experimental: opt-in in Settings → Experimental, off by default

- `apps/server/src/modules/runners/`: `runtime.ts`
- `apps/server/src/modules/workspace-tools/`: `routes.ts`
- `apps/server/src/modules/workspace-tools/test/`: `herdr-experimental.test.ts`, `herdr-live-lease.test.ts`, `herdr-live.test.ts`, `herdr.test.ts`
- `apps/server/test/`: `features.test.ts`
- `apps/web/src/modules/dashboard/`: `LocalSessions.tsx`
- `apps/web/src/modules/runners/`: `DevicesPanel.tsx`, `herdr-gate.test.tsx`
- `apps/web/src/modules/workspace-tools/`: `DeviceSessionsSlot.tsx`, `HerdrLivePage.tsx`, `herdr-live.ts`
- `crates/hive5-core/src/workspace/`: `herdr.rs`, `mod.rs`
- `packages/contracts/src/`: `device-sandbox.ts`, `features.ts`

## D48: Runners on a VPS: one-time admin tokens, the device belongs to the admin

- `apps/desktop/src-tauri/src/`: `ipc.rs`
- `apps/server/src/modules/runners/routes/`: `host-runner.ts`, `pairing-tokens.ts`
- `packages/contracts/src/`: `runner-install.ts`, `runner-pairing.ts`

## D49: Landing page languages are separate URLs, no automatic language redirect

- `apps/landing/`: `build.ts`

## D50: First run: connect, run locally or on a VPS; first admin by e-mail + password with a one-time setup token

- `apps/server/src/`: `app.ts`
- `apps/server/src/core/`: `config.ts`, `identity.ts`
- `apps/server/src/core/auth/`: `passwords.ts`, `routes.ts`, `setup.ts`
- `apps/server/src/modules/runners/routes/`: `host-runner.ts`
- `apps/server/test/`: `setup-password.test.ts`
- `apps/web/src/app/`: `FirstRunPage.tsx`, `LoginPage.tsx`
- `apps/web/src/app/first-run/`: `AdminSetupForm.tsx`, `ChoiceStep.tsx`, `PasswordLoginForm.tsx`, `first-run.test.tsx`, `messages.ts`
- `apps/web/src/lib/`: `auth.ts`
- `packages/contracts/src/`: `api-errors.ts`, `api.ts`

## D51: Tailscale integration for "Add VPS": opt-in per org, admin only, secret sealed on the server, one-time short-lived tagged auth keys

- `apps/server/src/modules/tailscale/`: `integration.ts`, `routes.ts`
- `apps/server/src/modules/runners/`: `index.ts`, `tailscale.ts`
- `apps/server/src/modules/runners/routes/`: `pairing-tokens.ts`
- `apps/server/src/modules/runners/test/`: `runners-tailscale-marketplace.test.ts`, `runners-tailscale.test.ts`
- `apps/web/src/modules/runners/`: `TailscaleSettings.tsx`, `module.tsx`, `vps-api.ts`
- `packages/contracts/src/`: `api-errors.ts`, `marketplace-permissions.ts`, `server-contract.ts`, `tailscale.ts`

## D52: Code review with another model than the author: "different from the author" rule, per-provider limits, one payer

- `apps/server/src/modules/agents/`: `repo.ts`, `reviews.ts`, `routes.ts`, `runner.ts`, `service.ts`, `types.ts`
- `apps/server/src/modules/agents/test/`: `device-reviews.test.ts`, `reviews.test.ts`
- `apps/server/src/modules/workflows/`: `engine.ts`, `executors.ts`, `graph.ts`, `multi-review.ts`, `routes.ts`
- `apps/web/src/`: `shell.ts`
- `apps/web/src/app/review-findings/`: `ReviewFindingsPanel.tsx`, `messages.ts`, `review-findings.test.tsx`
- `apps/web/src/modules/agents/`: `ReviewModelField.tsx`, `RunPage.tsx`, `module.tsx`, `review-model.test.tsx`, `types.ts`
- `apps/web/src/modules/agents/review/`: `CodeReview.tsx`, `ResultReviewPanel.tsx`, `code-review.test.tsx`
- `apps/web/src/modules/workflows/`: `ConfigPanel.tsx`, `RunPage.tsx`
- `crates/hive5-core/src/`: `judge.rs`, `review_git.rs`
- `packages/contracts/src/`: `agents-v3.ts`, `agents.ts`, `code-review-merge.test.ts`, `code-review-merge.ts`, `code-review-view.test.ts`, `code-review-view.ts`, `code-review.test.ts`, `code-review.ts`, `device-review.ts`, `result-review.ts`, `runs.ts`
- `packages/contracts/src/services/`: `agents.ts`

## D53: Agent isolation: native sandbox everywhere first, containers as an opt-in runner mode later

- `apps/server/src/modules/agents/`: `egress.ts`, `index.ts`, `routes.ts`, `runner.ts`
- `apps/server/src/modules/agents/test/`: `agents.test.ts`, `egress.test.ts`
- `apps/server/src/modules/runners/`: `repo.ts`, `service.ts`
- `apps/server/src/modules/runners/routes/`: `devices.ts`
- `apps/server/src/modules/runners/test/`: `runners-sandbox.test.ts`
- `apps/web/src/app/`: `module-provided.tsx`
- `apps/web/src/modules/agents/`: `RunWhere.tsx`, `SandboxBadge.tsx`, `egress.tsx`, `module.tsx`
- `apps/web/src/modules/runners/`: `SandboxSettings.tsx`, `api.ts`, `sandbox.messages.ts`, `sandbox.test.tsx`, `sandbox.ts`
- `crates/hive5-core/src/`: `config.rs`, `seatbelt.rs`, `seccomp.rs`
- `crates/hive5-core/src/egress/`: `mod.rs`
- `crates/hive5-core/src/runner/`: `sandbox.rs`
- `crates/hive5-core/src/runner/client/`: `jobs.rs`, `session.rs`
- `crates/hive5-core/tests/`: `runner.rs`
- `packages/contracts/src/`: `device-sandbox.test.ts`, `device-sandbox.ts`, `devices.ts`, `egress.ts`, `modules.ts`, `run-runner.ts`, `runner-jobs.ts`, `server-contract.ts`

## D54: External workspace tools (herdr, Orca, Rex) share one adapter layer and the D12/D46 rules; each is its own experimental feature, off by default

- `apps/server/src/modules/runners/`: `hub.ts`, `runtime.ts`
- `apps/server/src/modules/workspace-tools/`: `orca-handoff.ts`
- `apps/server/src/modules/workspace-tools/test/`: `orca-handoff.test.ts`, `orca.test.ts`, `rex.test.ts`
- `apps/web/src/modules/dashboard/`: `LocalSessions.tsx`
- `apps/web/src/modules/runners/`: `DevicesPanel.tsx`, `module.tsx`, `orca-handoff.test.tsx`, `orca.test.tsx`, `rex.test.tsx`
- `apps/web/src/modules/workspace-tools/`: `DeviceSessionsSlot.tsx`, `OrcaHandoffPanel.tsx`, `OrcaPreviewPage.tsx`, `OrcaSettings.tsx`, `RexSessionPage.tsx`, `RexSettings.tsx`, `orca-handoff.messages.ts`, `tools.ts`
- `apps/web/src/modules/tasks/`: `comment-body.test.tsx`
- `crates/hive5-core/src/runner/client/`: `live.rs`, `server.rs`, `session.rs`
- `crates/hive5-core/src/workspace/`: `mod.rs`, `orca.rs`, `orca_handoff.rs`, `orca_live.rs`, `rex.rs`
- `crates/hive5-core/tests/`: `runner.rs`
- `packages/contracts/src/`: `device-sandbox.ts`, `devices.ts`, `features.ts`, `orca-handoff.test.ts`, `orca-handoff.ts`, `runner-protocol.ts`, `server-contract.ts`

## D55: Agent network allowlist on by default; Hive5's own tools through a pinned MCP origin

- `apps/web/src/modules/agents/`: `network.tsx`

## D57: "Decide and report" for very long flows: the agent picks its recommended option, people review and change it on a click

- `apps/server/src/modules/agents/`: `approvals.ts`, `decide-and-report.ts`, `decision-changes.ts`, `decision-report.ts`, `flow-budget.ts`, `index.ts`, `limit-routes.ts`, `prompt.ts`, `refuse-and-continue.ts`, `routes.ts`, `runner.ts`, `service.ts`, `tools.ts`, `types.ts`, `window-share.ts`
- `apps/server/src/modules/agents/test/`: `decide-and-report.test.ts`, `decide-tools.test.ts`, `decision-changes.test.ts`, `decision-inbox.test.ts`, `device-reviews.test.ts`, `flow-budget.test.ts`, `refuse-and-continue.test.ts`
- `apps/server/src/modules/workflows/`: `decide-and-report.test.ts`, `draft.ts`, `engine.ts`, `executors.ts`, `graph.ts`, `index.ts`, `long-flow.test.ts`, `long-flow.ts`, `multi-review.ts`, `revision.test.ts`, `revision.ts`, `routes.ts`, `service.ts`, `store.ts`, `types.ts`
- `apps/web/src/`: `module-api.ts`, `shell.ts`
- `apps/web/src/app/`: `DecideAndReport.tsx`, `decide-and-report.messages.ts`, `decide-and-report.test.tsx`
- `apps/web/src/app/notice-island/`: `store.ts`
- `apps/web/src/modules/agents/`: `AgentPage.tsx`, `RunPage.tsx`, `agent-decisions.tsx`, `decisions.messages.ts`, `flow-budget.messages.ts`, `flow-budget.tsx`, `limit-pause-card.tsx`, `module.tsx`, `start-flow.messages.ts`, `start-flow.tsx`, `tool-refusals.tsx`
- `apps/web/src/modules/dashboard/`: `CountersWidget.tsx`, `InboxView.tsx`, `inbox-logic.ts`, `logic.ts`
- `apps/web/src/modules/workflows/`: `ConfigPanel.tsx`, `DecisionBox.tsx`, `LongFlowSettings.tsx`, `RunPage.tsx`, `StartRunDialog.tsx`, `WorkflowEditor.tsx`, `api.ts`, `decide-and-report.test.tsx`, `graph-utils.ts`
- `crates/hive5-core/src/`: `review_git.rs`
- `packages/contracts/src/`: `agent-decisions.ts`, `api-errors.ts`, `dashboard.ts`, `device-review.ts`, `events.ts`, `flow-budget.test.ts`, `inbox.ts`, `limit-guard.ts`, `server-contract.ts`, `tool-refusals.ts`, `workflows.ts`
- `packages/contracts/src/services/`: `agents.ts`, `workflows.ts`
- `scripts/`: `e2e-smoke.ts`

## D58: Merging a pull request and pushing to the default branch are stop rules

- `apps/server/src/modules/agents/`: `refuse-and-continue.ts`, `stop-rules.ts`
- `packages/contracts/src/`: `permission-rules.ts`, `tool-refusals.ts`

## D59: The sidebar lists only sections; a section's sub-pages and views are tabs on its screen (Chat and Tasks keep their entity lists)

- `apps/web/src/`: `module-api.ts`
- `apps/web/src/app/`: `SettingsPage.tsx`, `Shell.tsx`, `shell/menu-views.tsx`, `shell-fixes.test.ts`
- `apps/web/src/app/support/`: `SupportPage.tsx`
- `apps/web/src/modules/agents/`: `AgentGroups.tsx`, `tabs.tsx`
- `apps/web/src/modules/automations/`: `AutomationsPage.tsx`, `views.ts`
- `apps/web/src/modules/dashboard/`: `DashboardPage.tsx`, `LimitsWidget.tsx`, `tab.ts`
- `apps/web/src/modules/files/`: `FilesPage.tsx`, `files.test.tsx`, `tabs.tsx`
- `apps/web/src/modules/knowledge/`: `DocsPage.tsx`, `components.tsx`, `tree.tsx`
- `apps/web/src/modules/marketplace/`: `tabs.tsx`
- `apps/web/src/modules/team/`: `TeamLimitsLink.tsx`, `module.tsx`
- `apps/web/src/ui/`: `NavTabs.tsx`

## D60: Agents run only on the payer's own runners; the server coordinates and syncs

- `/`: `docker-compose.yml`
- `apps/desktop/src-tauri/src/`: `core.rs`
- `apps/landing/public/`: `compose.yml`
- `apps/server/src/`: `sdk.ts`
- `apps/server/src/core/`: `config.ts`
- `apps/server/src/modules/agents/`: `continue-run.ts`, `decision-changes.ts`, `index.ts`, `providers.ts`, `quick-judge.ts`, `repo.ts`, `review-git.ts`, `reviews.ts`, `routes.ts`, `runner-choice.ts`, `runner.ts`, `types.ts`
- `apps/server/src/modules/agents/test/`: `continue-run.test.ts`, `device-reviews.test.ts`, `device-routing.test.ts`, `egress.test.ts`, `provider-logins.test.ts`, `quick-judge-device.test.ts`, `quick-judge.test.ts`, `runner-choice.test.ts`, `runners.test.ts`, `server-runtime-off.test.ts`
- `apps/server/src/modules/automations/`: `automations.test.ts`, `engine.ts`, `index.ts`, `provenance.test.ts`, `provenance.ts`, `repo.ts`, `run-where.test.ts`, `schemas.ts`, `service.ts`, `types.ts`
- `apps/server/src/modules/chat/`: `agent-runner.ts`, `index.ts`, `routes.ts`
- `apps/server/src/modules/runners/`: `hub.ts`, `repo.ts`, `service.ts`
- `apps/server/src/modules/runners/test/`: `runners-provider-login.test.ts`
- `apps/server/src/modules/team/`: `service.ts`
- `apps/server/src/modules/workflows/`: `decide-and-report.test.ts`, `draft.ts`, `engine.test.ts`, `engine.ts`, `executors.ts`, `gates.test.ts`, `index.ts`, `modules-off.test.ts`, `routes.ts`, `run-where.test.ts`, `service.ts`, `store.ts`
- `apps/server/test/`: `fake-device.ts`, `fake-runners.ts`, `helpers.ts`
- `apps/web/src/`: `module-api.ts`, `shell.ts`
- `apps/web/src/app/`: `DeviceWait.tsx`, `LoginPage.tsx`, `devices.messages.ts`, `module-provided.tsx`, `offer-host-runner.ts`
- `apps/web/src/app/first-run/`: `VpsStep.tsx`
- `apps/web/src/app/onboarding/`: `steps.ts`
- `apps/web/src/modules/agents/`: `AgentForm.tsx`, `AgentPage.tsx`, `AiAccountsPanel.tsx`, `OnboardingAiStep.tsx`, `RunPage.tsx`, `RunWhere.tsx`, `SandboxBadge.tsx`, `WorkBlock.tsx`, `ai-accounts.test.tsx`, `api.ts`, `composer-context.tsx`, `continue-run.tsx`, `module.tsx`, `network.tsx`, `profile.messages.ts`
- `apps/web/src/modules/automations/`: `AutomationDetail.tsx`, `AutomationEditor.tsx`, `logic.ts`, `types.ts`
- `apps/web/src/modules/chat/components/`: `MessageItem.tsx`
- `apps/web/src/modules/chat/components/message/`: `payer.tsx`
- `apps/web/src/modules/dashboard/`: `DashboardPage.tsx`, `LimitsWidget.test.tsx`, `LimitsWidget.tsx`
- `apps/web/src/modules/runners/`: `AddDevice.tsx`, `DevicesPanel.tsx`, `HostRunner.tsx`, `ProviderLogin.tsx`, `RunnerSelect.tsx`, `add-device.messages.ts`, `add-vps.ts`, `api.ts`, `host-runner.messages.ts`, `module.tsx`, `runner-select.test.tsx`
- `apps/web/src/modules/workflows/`: `RunPage.tsx`, `RunWhereSettings.tsx`, `RunsList.tsx`, `WorkflowEditor.tsx`, `api.ts`, `graph-utils.ts`, `meta.ts`, `run-status-badge.test.tsx`
- `crates/hive5-core/src/`: `judge.rs`, `provider_login.rs`, `provider_status.rs`, `review_git.rs`
- `crates/hive5-core/src/runner/client/`: `jobs.rs`, `mod.rs`, `session.rs`
- `crates/hive5-core/tests/`: `runner.rs`
- `deploy/`: `compose.yml`
- `docker/`: `hive-entrypoint.sh`
- `packages/contracts/src/`: `agent-network.ts`, `api-errors.ts`, `api-responses.ts`, `automations.ts`, `device-provider-login.ts`, `device-review.ts`, `devices.ts`, `modules.ts`, `payer.ts`, `providers.ts`, `quick-judge.ts`, `run-continue.ts`, `run-runner.ts`, `run-where.ts`, `runner-protocol.ts`, `server-messages.en.ts`, `server-messages.pl.ts`, `team.ts`, `workflows.ts`
- `packages/contracts/src/services/`: `agents.ts`, `runners.ts`
- `scripts/`: `e2e-smoke.ts`

## D61: No right sidebar: secondary content lives on the page, in a "…" menu or a dialog; the workflow editor keeps its own panel

- `apps/web/src/`: `module-api.ts`
- `apps/web/src/app/`: `Shell.tsx`, `command-palette.test.tsx`, `top-bar-slots.tsx`
- `apps/web/src/app/profile/`: `PersonProfile.tsx`
- `apps/web/src/modules/agents/`: `AgentPage.tsx`, `AgentProfileSlot.tsx`, `module.tsx`
- `apps/web/src/modules/automations/`: `AutomationDetail.tsx`
- `apps/web/src/modules/chat/`: `ChannelView.tsx`, `header-menu.tsx`, `profile-panel.ts`
- `apps/web/src/modules/chat/channel/`: `ChannelDialogs.tsx`, `ChannelHeader.tsx`
- `apps/web/src/modules/chat/components/`: `ChatProfileDialog.tsx`, `ProfileLink.tsx`
- `apps/web/src/modules/chat/panel/`: `ChannelOptions.tsx`, `fields.tsx`
- `apps/web/src/modules/chat/people/`: `PeoplePage.tsx`
- `apps/web/src/modules/dashboard/`: `CustomizePanel.tsx`, `DashboardPage.tsx`
- `apps/web/src/modules/knowledge/`: `DocDetails.tsx`, `DocPage.tsx`
- `apps/web/src/modules/marketplace/`: `ItemPage.tsx`
- `apps/web/src/modules/tasks/`: `TaskDrawer.tsx`, `TasksPage.tsx`
- `apps/web/src/modules/workflows/`: `RunPage.tsx`, `WorkflowEditor.tsx`

## D63: One form pattern: actions in the header, one primary, Delete in "…", a leave guard, no shortcut hints

- `apps/web/src/app/`: `SettingsPage.tsx`, `leave-guard.tsx`
- `apps/web/src/modules/agents/`: `AgentForm.tsx`, `NewAgentPage.tsx`, `chain-brake-settings.tsx`, `egress.test.tsx`, `egress.tsx`, `new-agent.test.tsx`, `stop-rules.test.tsx`, `stop-rules.tsx`
- `apps/web/src/modules/automations/`: `AutomationEditor.tsx`
- `apps/web/src/modules/chat/decisions/`: `DecisionTokensCard.tsx`, `decision-tokens.test.tsx`
- `apps/web/src/modules/knowledge/`: `DocEditorPage.tsx`, `MemoryPage.tsx`
- `apps/web/src/modules/marketplace/`: `ItemPage.tsx`, `OrgItemEditor.tsx`
- `apps/web/src/modules/marketplace/templates/`: `NewChannelFromTemplate.tsx`
- `apps/web/src/modules/workflows/`: `WorkflowEditor.tsx`
- `apps/web/src/ui/`: `FormHeader.tsx`, `form-header.test.tsx`

## D64: Setup without copying secrets: SSH from the desktop app is the trust anchor, a setup link as fallback, pairing and provider login without a pasted secret

- `apps/desktop/src-tauri/src/`: `commands.rs`, `error.rs`, `ipc.rs`, `server_ssh.rs`, `setup_token_ssh.rs`
- `apps/landing/public/`: `runner.sh`, `server.sh`
- `apps/landing/src/`: `installers.test.ts`
- `apps/server/src/modules/runners/`: `hub.ts`
- `apps/server/src/modules/runners/routes/`: `host-runner.ts`, `pairing.ts`, `provider-login.ts`
- `apps/server/src/modules/runners/test/`: `runners-host-claim.test.ts`, `runners-provider-login.test.ts`
- `apps/web/src/app/`: `FirstRunPage.tsx`, `LoginPage.tsx`
- `apps/web/src/app/first-run/`: `SshSetupTokenDialog.tsx`, `VpsSshInstall.tsx`, `VpsStep.tsx`, `consume-setup-link.ts`, `setup-token.ts`, `ssh-setup-token.ts`, `vps-ssh-install.ts`
- `apps/web/src/modules/runners/`: `AddVpsDialog.tsx`, `HostRunner.tsx`, `PairByCode.tsx`, `ProviderLogin.tsx`, `pair-code.messages.ts`, `provider-login.messages.ts`
- `apps/web/src/platform/`: `index.ts`, `vps.ts`
- `crates/hive5-core/src/`: `provider_login.rs`
- `crates/hive5-core/tests/`: `runner.rs`
- `packages/contracts/src/`: `device-login.test.ts`, `device-provider-login.ts`, `runner-install.ts`, `runner-pairing.ts`, `runner-protocol.ts`
- `packaging/core/`: `test-server-host-runner.sh`, `test-setup-no-secrets.sh`

## D65: One default for where a person's runs go: the preferred device; a device is chosen only per start

- `apps/server/src/modules/automations/`: `engine.ts`, `provenance.test.ts`, `schemas.ts`, `types.ts`
- `apps/server/src/modules/chat/`: `agent-runner.ts`
- `apps/server/src/modules/workflows/`: `executors.ts`, `gates.test.ts`
- `apps/web/src/app/`: `module-provided.tsx`, `runner-label.tsx`
- `apps/web/src/lib/`: `composer-options.ts`
- `apps/web/src/modules/agents/`: `AgentPage.tsx`, `composer-context.tsx`
- `apps/web/src/modules/runners/`: `RunnerSelect.tsx`, `runner-select.messages.ts`, `runner-select.test.tsx`

## D66: Run content belongs to its participants; work is split by project, knowledge stays shared

- `apps/server/src/modules/agents/`: `access.ts`, `approvals.ts`, `dashboard.ts`, `index.ts`, `reviews.ts`, `routes.ts`, `run-shares.ts`, `runner.ts`, `tool-project.ts`, `tools.ts`
- `apps/server/src/modules/agents/test/`: `approval-audience.test.ts`, `continue-run.test.ts`, `payer.test.ts`, `run-participants.test.ts`, `run-shares.test.ts`, `tool-project.test.ts`
- `apps/server/src/modules/knowledge/`: `routes.ts`, `service.ts`
- `apps/server/src/modules/workflows/`: `dashboard.ts`, `engine.ts`, `index.ts`, `manual-completion.test.ts`, `participants.test.ts`, `participants.ts`, `routes.ts`, `store.ts`
- `apps/web/src/modules/agents/`: `AgentMemoryCard.tsx`, `RunPage.tsx`, `run-share.messages.ts`, `run-share.tsx`
- `apps/web/src/modules/workflows/`: `RunPage.tsx`, `RunPrivate.tsx`, `RunsList.tsx`, `api.ts`, `run-private.test.ts`, `types.ts`
- `packages/contracts/src/`: `agents-v3.ts`, `knowledge.ts`, `result-review.ts`, `run-shares.ts`, `runs.ts`, `workflows.ts`
- `packages/contracts/src/services/`: `knowledge.ts`

## D67: Continue a finished run: a new linked run, the caller pays; "End by itself" or "Wait for me"

- `apps/server/src/modules/agents/`: `continue-run.ts`, `conversation-erase.ts`, `index.ts`, `repo.ts`, `reviews.ts`, `runner-choice.ts`, `runner.ts`, `types.ts`
- `apps/server/src/modules/agents/test/`: `continue-run.test.ts`, `private-retention.test.ts`, `resume-window.test.ts`, `reviews.test.ts`
- `apps/server/src/modules/runners/`: `hub.ts`
- `apps/server/src/modules/tasks/`: `routes.ts`
- `apps/web/src/app/notice-island/`: `store.ts`
- `apps/web/src/modules/agents/`: `AgentPage.tsx`, `RunEndPanel.tsx`, `RunPage.tsx`, `WorkBlock.tsx`, `continue-run.test.tsx`, `continue-run.tsx`, `continue.messages.ts`, `module.tsx`, `run-end-panel.test.tsx`
- `apps/web/src/modules/dashboard/`: `InboxView.tsx`
- `apps/web/src/modules/runners/`: `DevicesPanel.tsx`
- `apps/web/src/modules/tasks/`: `TaskDrawer.tsx`, `dialogs.tsx`, `messages.ts`
- `crates/hive5-core/src/runner/`: `outbox.rs`
- `crates/hive5-core/src/runner/client/`: `cleanup.rs`, `jobs.rs`
- `crates/hive5-core/tests/`: `runner.rs`
- `packages/contracts/src/`: `modules.ts`, `run-continue.ts`, `runner-jobs.ts`, `runner-protocol.ts`, `runs.ts`, `server-contract.ts`, `user-settings.ts`
- `packages/contracts/src/services/`: `agents.ts`

## D68: Desktop developer tool density and type: system UI font, Nunito only for brand moments, a theme-following sidebar, flat surfaces with alpha strokes, colours unchanged

- `apps/web/src/`: `styles.css`
- `apps/web/src/app/onboarding/`: `StepFrame.tsx`
- `apps/web/src/modules/dashboard/`: `DashboardGrid.tsx`
- `apps/web/src/modules/files/`: `FilesPage.tsx`
- `apps/web/src/modules/knowledge/`: `DocsPage.tsx`
- `apps/web/src/modules/marketplace/`: `components.tsx`
- `apps/web/src/modules/tasks/`: `TaskCard.tsx`
- `apps/web/src/modules/workflows/`: `FlowNode.tsx`
- `apps/web/src/ui/`: `Badge.tsx`, `Button.tsx`, `Input.tsx`, `cn.ts`

## D69: Section tabs and filter choices are pills; row-shaped data is a grouped list; a section's header keeps one width on every tab

- `apps/web/src/app/`: `SettingsPage.tsx`, `settings-page.test.tsx`
- `apps/web/src/app/profile/`: `PersonPage.tsx`, `PersonProfile.tsx`
- `apps/web/src/app/support/`: `SupportPage.tsx`
- `apps/web/src/modules/a2a/`: `A2APanel.tsx`
- `apps/web/src/modules/agents/`: `ActivityView.tsx`, `AgentForm.tsx`, `AgentPage.tsx`, `AgentProfileSlot.tsx`, `AgentSetup.tsx`, `AiAccountsPanel.tsx`, `RunEndPanel.tsx`, `UsagePanel.tsx`, `ai-accounts.test.tsx`, `autonomy.tsx`, `egress.tsx`, `learning.tsx`, `permission-rules.tsx`, `stop-rules.tsx`, `worktree-cleanup.tsx`
- `apps/web/src/modules/automations/`: `AutomationDetail.tsx`, `AutomationEditor.tsx`, `AutomationsPage.tsx`, `IntegrationsPanel.tsx`, `components.tsx`
- `apps/web/src/modules/chat/components/`: `ChatProfileDialog.tsx`
- `apps/web/src/modules/chat/decisions/`: `DecisionTokensCard.tsx`, `decision-tokens.test.tsx`
- `apps/web/src/modules/chat/people/`: `PeoplePage.tsx`
- `apps/web/src/modules/dashboard/`: `AgentsWidget.tsx`, `CountersWidget.tsx`, `DashboardGrid.tsx`, `DashboardPage.tsx`, `DecisionsWidget.tsx`, `InboxView.tsx`, `LimitsWidget.tsx`, `LocalSessions.tsx`, `RecapWidget.tsx`, `V3Widgets.tsx`
- `apps/web/src/modules/files/`: `FilesPage.tsx`, `files.test.tsx`
- `apps/web/src/modules/knowledge/`: `DocsPage.tsx`, `HistoryPanel.tsx`, `McpPage.tsx`, `MemoryPage.tsx`, `RulesPage.tsx`, `components.tsx`
- `apps/web/src/modules/marketplace/`: `ContentView.tsx`, `ItemPage.tsx`, `MarketplacePage.tsx`, `components.tsx`
- `apps/web/src/modules/runners/`: `DevicesPanel.tsx`, `ThisDevice.tsx`
- `apps/web/src/modules/tasks/`: `Board.tsx`, `TaskDrawer.tsx`, `boards.tsx`, `dialogs.tsx`
- `apps/web/src/modules/team/`: `TeamPage.tsx`
- `apps/web/src/modules/workflows/`: `GateRulesSettings.tsx`, `RunPage.tsx`, `RunPrivate.tsx`, `RunsList.tsx`, `WorkflowsPage.tsx`
- `apps/web/src/ui/`: `List.tsx`, `NavTabs.tsx`, `Tabs.tsx`

## D70: The conversation looks like a calm AI chat app: bubbles by default, neutral fills, a header pill, one composer field

- `apps/web/src/`: `styles.css`
- `apps/web/src/app/`: `DeviceWait.tsx`
- `apps/web/src/modules/agents/`: `AgentSetup.tsx`, `ApprovalCard.tsx`, `RunPage.tsx`, `WorkBlock.tsx`, `continue-run.tsx`, `learning.tsx`
- `apps/web/src/modules/chat/`: `ChannelView.tsx`
- `apps/web/src/modules/chat/channel/`: `ChannelFooter.tsx`, `ChannelHeader.tsx`
- `apps/web/src/modules/chat/appearance/`: `appearance.css`, `appearance.ts`
- `apps/web/src/modules/chat/components/`: `AttachMenu.tsx`, `Composer.tsx`, `ComposerHints.tsx`, `ConversationStateBar.tsx`, `DaySeparator.tsx`, `ImportedConversationBar.tsx`, `MessageItem.tsx`, `tools-placement.ts`
- `apps/web/src/modules/chat/components/composer/`: `SendControls.tsx`
- `apps/web/src/modules/chat/components/message/`: `MessageMain.tsx`, `MessageTools.tsx`
- `apps/web/src/modules/dashboard/`: `AskAgentWidget.tsx`, `DecisionsWidget.tsx`, `SetupCard.tsx`
- `apps/web/src/modules/runners/`: `AddDevice.tsx`
- `apps/web/src/modules/tasks/`: `CommentBody.tsx`, `TaskDrawer.tsx`
- `apps/web/src/modules/workflows/`: `DecisionBox.tsx`, `GateDecision.tsx`, `RunPage.tsx`
- `apps/web/src/ui/`: `ComposerField.tsx`
- `packages/contracts/src/`: `chat-appearance.ts`

## D71: Pinned agents on top of the chat sidebar, conversation rows with a preview, quiet counters and sentence-case headings

- `apps/server/src/core/`: `core-routes.ts`
- `apps/server/src/modules/chat/`: `service.ts`
- `apps/web/src/app/`: `SidebarFilters.tsx`, `pinned-agents.tsx`
- `apps/web/src/lib/`: `plain-text.ts`
- `apps/web/src/modules/agents/`: `AgentGroups.tsx`, `AgentPage.tsx`
- `apps/web/src/modules/agents/agent/`: `AgentHeader.tsx`
- `apps/web/src/modules/chat/`: `ChatRealtime.tsx`, `PinnedAgents.tsx`, `Sidebar.tsx`, `module.tsx`, `sidebar-rows.tsx`
- `apps/web/src/ui/`: `Avatar.tsx`, `mascots.ts`
- `packages/contracts/src/`: `api-responses.ts`, `chat-sidebar.ts`, `user-settings.ts`

## D72: A chat layout saved as Flat before the appearance had a version moves to Bubbles once

- `apps/server/test/`: `chat-layout-migration.test.ts`
- `apps/web/src/modules/chat/appearance/`: `appearance.ts`
- `packages/contracts/src/`: `chat-appearance.ts`, `user-settings.ts`

## D73: The landing page follows the app's design language

- `apps/landing/`: `build.ts`

## D74: Members install from the Marketplace and create their own items

- `apps/server/src/modules/marketplace/`: `marketplace.test.ts`, `routes.ts`, `service.ts`, `template-channels.ts`
- `apps/web/src/modules/marketplace/`: `ItemPage.tsx`, `OnboardingAgentsStep.tsx`, `api.ts`, `item-page.test.tsx`, `permissions.ts`
- `apps/web/src/modules/marketplace/templates/`: `NewChannelFromTemplate.tsx`
- `packages/contracts/src/`: `marketplace-permissions.ts`

## D75: The conversation header has a Members button; DMs have no details dialog

- `apps/web/src/modules/chat/`: `ChannelView.tsx`, `header-menu.tsx`, `menus.test.tsx`
- `apps/web/src/modules/chat/channel/`: `ChannelDialogs.tsx`, `ChannelHeader.tsx`
- `apps/web/src/modules/chat/panel/`: `ChannelOptions.tsx`, `channel-options.test.tsx`

## D76: First-run onboarding; every user ends it with a project

- `apps/server/src/core/`: `core-routes.ts`
- `apps/server/src/modules/tasks/`: `index.ts`
- `apps/server/test/`: `onboarding-flow.test.ts`
- `apps/web/src/`: `module-api.ts`
- `apps/web/src/app/`: `SettingsPage.tsx`, `shell/menu-views.tsx`, `session.tsx`
- `apps/web/src/app/onboarding/`: `OnboardingGate.tsx`, `OnboardingPage.tsx`, `OnboardingSteps.tsx`, `messages.ts`, `steps.ts`, `use-onboarding-facts.ts`
- `apps/web/src/modules/agents/`: `OnboardingAiStep.tsx`, `module.tsx`, `provides.ts`
- `apps/web/src/modules/dashboard/`: `SetupCard.tsx`
- `apps/web/src/modules/marketplace/`: `OnboardingAgentsStep.tsx`, `module.tsx`
- `apps/web/src/modules/runners/`: `OnboardingDeviceStep.tsx`, `module.tsx`, `provides.ts`
- `packages/contracts/src/`: `onboarding-flow.test.ts`, `onboarding-flow.ts`, `user-settings.ts`

## D77: "What's new" after an update: release notes in the repo, one app version, shown once per person per version

- `.github/workflows/`: `release.yml`
- `apps/server/src/core/`: `core-routes.ts`
- `apps/server/test/`: `last-seen-release-migration.test.ts`
- `apps/web/`: `vite.config.ts`, `vitest.config.ts`
- `apps/web/src/app/`: `palette-data.ts`, `router.tsx`
- `apps/web/src/app/support/`: `SupportPage.tsx`
- `apps/web/src/app/whats-new/`: `WhatsNew.tsx`, `WhatsNewPage.tsx`, `messages.ts`, `release-meta.ts`, `releases.messages.ts`, `releases.ts`, `show.ts`, `version.ts`
- `apps/web/src/ui/`: `Dialog.tsx`
- `packages/contracts/src/`: `release.ts`, `user-settings.ts`

## D78: Channel settings hold only the settings; list pages share one centred width; onboarding actions always in the footer

- `apps/web/src/app/onboarding/`: `OnboardingPage.tsx`, `OnboardingSteps.tsx`
- `apps/web/src/modules/chat/`: `header-menu.tsx`
- `apps/web/src/modules/chat/panel/`: `ChannelOptions.tsx`, `channel-options.test.tsx`
- `apps/web/src/modules/knowledge/`: `components.tsx`
- `apps/web/src/modules/tasks/`: `TasksPage.tsx`

## D79: Remove the channel router and the channel default board

- `apps/web/src/modules/chat/dialogs/`: `create-task-board.test.tsx`
- `packages/contracts/src/`: `server-contract.ts`

## D80: The Agents section of the sidebar lists the active sessions on my devices, with their worktree

- `apps/server/src/modules/agents/`: `access.ts`, `repo.ts`, `routes.ts`
- `apps/server/src/modules/agents/test/`: `active-runs.test.ts`, `device-reviews.test.ts`
- `apps/web/src/`: `module-api.ts`
- `apps/web/src/app/`: `shell/menu-views.tsx`, `shell-fixes.test.ts`, `sidebar-parts.tsx`
- `apps/web/src/modules/agents/`: `Realtime.tsx`, `SessionsSidebar.tsx`, `api.ts`, `module.tsx`, `sessions.messages.ts`, `sessions.ts`
- `apps/web/src/modules/runners/`: `module.tsx`
- `apps/web/src/modules/workspace-tools/`: `DeviceSessionsSlot.tsx`
- `packages/contracts/src/`: `api-responses.ts`, `modules.ts`

## D81: How many agents run at once on this computer is a setting of the desktop app

- `apps/web/src/modules/runners/`: `ThisDevice.tsx`

## D82: The agent controls live in the composer, like in AI coding tools: "Plan" for one message, the autonomy level, the model

- `apps/server/src/modules/chat/`: `agent-runner.ts`, `routes.ts`
- `apps/web/src/`: `module-api.ts`
- `apps/web/src/lib/`: `composer-options.ts`
- `apps/web/src/modules/agents/`: `AgentPage.tsx`, `composer-tools.tsx`, `composer.messages.ts`, `module.tsx`, `plan-first.tsx`
- `apps/web/src/modules/chat/`: `ChannelView.tsx`, `useChatActions.ts`
- `apps/web/src/modules/chat/channel/`: `ChannelFooter.tsx`, `use-channel-commands.ts`
- `apps/web/src/modules/chat/components/`: `Composer.tsx`
- `apps/web/src/modules/chat/components/composer/`: `composer-keys.ts`, `use-composer-submit.ts`
- `apps/web/src/modules/chat/panel/`: `ChannelOptions.tsx`
- `apps/web/src/ui/`: `ComposerField.tsx`

## D83: The composer's context row: the project, a repository and one of my devices, per conversation

- `apps/server/src/modules/chat/`: `agent-runner.ts`, `routes.ts`
- `apps/web/src/lib/`: `composer-options.ts`
- `apps/web/src/modules/agents/`: `composer-context.tsx`, `composer.messages.ts`
- `apps/web/src/modules/chat/`: `useChatActions.ts`

## D84: The agent page's "Start a run" field looks like the chat composer

- `apps/web/src/modules/agents/`: `AgentPage.tsx`, `autonomy.tsx`, `composer-context.tsx`, `composer-tools.tsx`

## D85: Different Claude accounts on one person's devices are normal; limits belong to the account

- `apps/server/src/modules/agents/`: `providers.ts`, `routes.ts`, `runner.ts`
- `apps/web/src/modules/agents/`: `AiAccountsPanel.tsx`, `api.ts`, `composer-context.tsx`, `device-accounts.ts`
- `packages/contracts/src/`: 
- `packages/contracts/src/services/`: `agents.ts`

## D86: Optional modules are switched per org by an admin; Tailscale comes from the Marketplace, admin only

- `apps/server/src/`: `app.ts`, `sdk.ts`
- `apps/server/src/core/`: `modules.ts`, `org-modules.ts`, `ws.ts`
- `apps/server/src/modules/a2a/`: `chat-bridge.ts`, `index.ts`, `server.ts`, `service.ts`, `tools.ts`
- `apps/server/src/modules/agents/`: `index.ts`, `prompt.ts`, `runner.ts`, `tools.ts`
- `apps/server/src/modules/agents/test/`: `modules-off-tools.test.ts`
- `apps/server/src/modules/apps/`: `webhooks.ts`
- `apps/server/src/modules/automations/`: `engine.ts`, `index.ts`, `modules-off.test.ts`, `polling.ts`, `routes.ts`
- `apps/server/src/modules/canvas/`: `index.ts`, `routes.ts`, `service.ts`
- `apps/server/src/modules/chat/`: `actions.ts`, `index.ts`
- `apps/server/src/modules/dashboard/`: `index.ts`
- `apps/server/src/modules/desktop/`: `index.ts`
- `apps/server/src/modules/files/`: `index.ts`
- `apps/server/src/modules/knowledge/`: `index.ts`, `mcp.ts`, `module-off.test.ts`
- `apps/server/src/modules/knowledge/code/`: `index.ts`
- `apps/server/src/modules/marketplace/`: `index.ts`, `template-channels.ts`
- `apps/server/src/modules/tailscale/`: `integration.ts`, `routes.ts`
- `apps/server/src/modules/runners/`: `index.ts`
- `apps/server/src/modules/runners/test/`: `runners-tailscale-marketplace.test.ts`
- `apps/server/src/modules/tasks/`: `index.ts`, `routes.ts`
- `apps/server/src/modules/team/`: `index.ts`, `modules-off.test.ts`, `service.ts`
- `apps/server/src/modules/workflows/`: `engine.ts`, `index.ts`, `modules-off.test.ts`
- `apps/server/test/`: `canvas-module-migration.test.ts`, `org-modules.test.ts`
- `apps/web/src/`: `shell.ts`
- `apps/web/src/app/`: `ModuleOffPage.tsx`, `ModulesPanel.tsx`, `SettingsPage.tsx`, `Shell.tsx`, `shell/menu-views.tsx`, `SidebarFilters.tsx`, `shell/nav.ts`, `module-provided.tsx`, `modules.messages.ts`, `modules.ts`, `palette-data.ts`, `router.tsx`
- `apps/web/src/app/onboarding/`: `use-onboarding-facts.ts`
- `apps/web/src/lib/`: `api.ts`, `org-modules.ts`, `provides.ts`, `slots.ts`, `ws.ts`
- `apps/web/src/modules/runners/`: `TailscaleSettings.tsx`
- `packages/contracts/src/`: `api-errors.ts`, `events.ts`, `marketplace-permissions.ts`, `org-modules.ts`, `server-contract.ts`, `tailscale.ts`
- `packages/contracts/src/services/`: `registry.ts`
- `packages/plugin-sdk/src/`: `manifest.ts`

## D88: A conversation with an agent can be deleted, only by the person alone in it

- `apps/server/src/modules/agents/`: `conversation-erase.ts`, `service.ts`
- `apps/server/src/modules/agents/test/`: `conversation-delete.test.ts`
- `apps/server/src/modules/chat/`: `conversations.ts`, `routes.ts`
- `apps/web/src/modules/chat/`: `ChannelView.tsx`, `ChatRealtime.tsx`, `api.ts`
- `apps/web/src/modules/chat/channel/`: `ChannelDialogs.tsx`, `ChannelTabs.tsx`, `use-tab-mutations.ts`
- `apps/web/src/modules/chat/components/`: `ConversationTabs.tsx`
- `packages/contracts/src/`: `events.ts`
- `packages/contracts/src/services/`: `agents.ts`

## D89: Archived projects are read-only; an admin deletes an archived project for good

- `apps/server/src/`: `app.ts`, `sdk.ts`
- `apps/server/src/core/`: `core-routes.ts`, `errors.ts`, `modules.ts`, `project-deletion.ts`
- `apps/server/src/modules/agents/`: `index.ts`, `project-delete.ts`, `workspace.ts`
- `apps/server/src/modules/automations/`: `index.ts`, `service.ts`
- `apps/server/src/modules/chat/`: `index.ts`, `service.ts`
- `apps/server/src/modules/knowledge/`: `index.ts`, `service.ts`
- `apps/server/src/modules/tasks/`: `index.ts`, `routes.ts`
- `apps/server/src/modules/workflows/`: `index.ts`, `routes.ts`
- `apps/server/test/`: `project-delete.test.ts`
- `apps/web/src/app/`: `ProjectLifecycle.tsx`, `shell/menu-views.tsx`, `session.tsx`
- `packages/contracts/src/`: `api-errors.ts`, `events.ts`, `server-contract.ts`

## D96: Stored JSON is decoded by a schema; a bad row falls back safely and is logged without content

- `apps/server/src/core/`: `json-column.ts`
- `apps/server/test/`: `json-column.test.ts`
- `packages/contracts/src/`: `stored-runs.ts`
- `apps/server/src/modules/agents/`: `autonomy.ts`, `run-event-codec.ts`, `run-event-codec.test.ts`
- `apps/server/src/modules/team/service/`: `start.ts`, `start.test.ts`
- `apps/server/src/modules/workflows/`: `stored-json.ts`, `stored-json.test.ts`
- `apps/server/src/modules/tasks/`: `stored-json.ts`, `stored-json.test.ts`
- `apps/server/src/modules/automations/`: `service.ts`
- `apps/server/src/modules/apps/`: `mapping.ts`

## D99: A run started by a workflow, an automation or a task waits in a queue at the device limit

- `apps/server/src/modules/agents/`: `repo.ts`, `runner.ts`, `index.ts`, `migrations/294_agents_run_queue.sql`
- `apps/server/src/modules/agents/run/`: `queue.ts`, `routing.ts`, `backends/device.ts`, `backends/backend.ts`
- `apps/server/src/modules/agents/test/`: `run-queue.test.ts`
- `apps/server/src/modules/runners/`: `hub.ts`, `service.ts`, `rejections.ts`
- `apps/web/src/app/`: `DeviceWait.tsx`
- `apps/web/src/modules/agents/`: `components.tsx`, `WorkBlock.tsx`, `run.messages.ts`
- `apps/web/src/modules/agents/run/`: `NextStep.tsx`, `RunHeader.tsx`, `RunHeaderParts.tsx`, `WaitingForRunner.tsx`
- `packages/contracts/src/`: `api-responses.ts`, `modules.ts`, `run-runner.ts`, `runner-jobs.ts`
- `packages/contracts/src/services/`: `runners.ts`

## D100: The apps runtime is its own required module `apps`; automations becomes a service layer

- `apps/server/src/modules/apps/`: `index.ts`, `service.ts`, `types.ts`, `store.ts`, `runtime.ts`, `mapping.ts`, `editor.ts`, `summary.ts`, `crypto.ts`, `webhooks.ts`
- `apps/server/src/modules/automations/`: `index.ts`, `integrations.ts`, `polling.ts`, `routes.ts`, `service.ts`
- `apps/server/src/modules/agents/`: `apps.ts`
- `apps/server/src/modules/workflows/executors/`: `action.ts`
- `apps/server/src/modules/marketplace/service/`: `apps.ts`
- `apps/server/src/modules/integrations-github/`: `index.ts`, `service.ts`
- `apps/server/src/modules/integrations-sentry/`: `index.ts`, `mapping.ts`
- `packages/contracts/src/services/`: `apps.ts`, `automations.ts`, `ports.ts`, `registry.ts`
- `tools/eslint-config/`: `index.mjs`

## D101: "Clone to this device": the desktop clones a project repository with the person's own git login

- `crates/hive5-core/src/`: `repo_clone.rs`, `repo_clone/tests.rs`, `protocol.rs`, `review_git.rs`, `daemon/mod.rs`, `runner/mod.rs`
- `crates/hive5-core/src/rpc/methods/`: `repo.rs`
- `crates/hive5-core/src/openrpc/`: `repo.rs`
- `crates/hive5-core/tests/`: `repo_clone.rs`
- `apps/desktop/src-tauri/src/core/`: `clone.rs`, `conn.rs`, `manager.rs`, `method.rs`
- `apps/desktop/src-tauri/src/commands/`: `hive5_core.rs`
- `apps/web/src/platform/`: `core.ts`
- `apps/web/src/modules/runners/`: `CloneRepo.tsx`, `ProjectPaths.tsx`, `repo-clone.ts`, `repo-paths.ts`, `clone.messages.ts`, `repo-clone.test.tsx`
- `packages/contracts/src/`: `core.ts`, `core-contract.ts`
- `packages/hive5-core-client/src/`: `protocol.ts`, `schema.ts`

## D102: A project channel run gets the project's only repository on the server too (refines D36)

- `apps/server/src/modules/agents/`: `repo-routing.ts`, `prompt.ts`, `README.md`
- `apps/server/src/modules/agents/run/`: `routing.ts`
- `apps/server/src/modules/agents/test/`: `repo-routing.test.ts`, `unit.test.ts`
- `apps/web/src/modules/agents/`: `run.messages.ts`
- `apps/web/src/modules/agents/run/`: `no-repository-note.test.tsx`
- `packages/contracts/src/`: `repo-routing.test.ts`

## D103: The owner sets "Agents at once" of a remote device from Settings → Devices (extends D81)

- `crates/hive5-core/src/runner/`: `mod.rs`, `client/server.rs`, `client/session.rs`
- `crates/hive5-core/src/`: `protocol.rs`, `openrpc/runner.rs`
- `crates/hive5-core/tests/`: `runner.rs`
- `apps/server/src/modules/runners/`: `hub.ts`, `runtime.ts`, `routes/devices.ts`, `README.md`
- `apps/server/src/modules/runners/test/`: `runners-max-runs.test.ts`
- `apps/web/src/modules/runners/`: `MaxRuns.tsx`, `ThisDevice.tsx`, `DevicesPanel.tsx`, `api.ts`, `messages.ts`, `max-runs.test.tsx`
- `packages/contracts/src/`: `devices.ts`, `runner-protocol.ts`, `core-contract.ts`, `schemas/runner-devices.ts`, `server-messages.en.ts`, `server-messages.pl.ts`

## D104: A workflow that reads the task needs one; "Run workflow" never creates a task by itself

- `packages/contracts/src/`: `workflow-needs-task.ts`, `workflow-needs-task.test.ts`, `workflows.ts`, `modules.ts`, `schemas/automations.ts`, `server-messages.en.ts`, `server-messages.pl.ts`
- `apps/server/src/modules/workflows/`: `definition-row.ts`, `service.ts`, `needs-task.test.ts`, `README.md`
- `apps/server/src/modules/workflows/engine/`: `start.ts`
- `apps/server/src/modules/automations/`: `routes.ts`, `needs-task.test.ts`, `README.md`
- `apps/web/src/modules/automations/`: `needs-task.ts`, `needs-task.messages.ts`, `NeedsTaskWarning.tsx`, `AutomationEditor.tsx`, `needs-task.test.tsx`

## D105: Settings are grouped by topic, every panel says whom it changes, and the command palette finds every panel

- `apps/web/src/`: `module-api.ts`, `shell.ts`
- `apps/web/src/app/`: `SettingsPage.tsx`, `settings.messages.ts`, `palette-data.ts`, `messages.ts`, `settings-page.test.tsx`, `command-palette.test.tsx`
- `apps/web/src/app/settings/`: `panels.ts`, `use-settings-tab.ts`
- `apps/web/src/lib/`: `palette.ts`, `palette.test.ts`
- `apps/web/src/modules/*/module.tsx` (every module with `settingsSections`) and their message catalogs
- `apps/web/src/modules/agents/`: `chain-brake-settings.tsx`

## D106: Every organization has a built-in Guide agent that cannot be removed

- `catalog/agents/hive5-guide/0.1.0/`, `catalog/skills/hive5-product-guide/0.1.0/`
- `packages/contracts/src/`: `guide.ts`, `marketplace-permissions.ts`, `server-messages.marketplace.en.ts`, `server-messages.marketplace.pl.ts`
- `apps/server/src/modules/marketplace/`: `guide.ts`, `index.ts`, `routes.ts`, `service/install.ts`, `service/settings.ts`, `guide.test.ts`, `README.md`
- `apps/server/src/modules/agents/`: `live-agent.ts`, `service.ts`, `README.md`
- `apps/web/src/modules/agents/`: `provides.ts`, `AgentPage.tsx`, `AgentForm.tsx`, `GuideSetupCard.tsx`, `guide-dm.ts`, `module.tsx`, `guide-setup-card.test.tsx` (PLQ-686: setup card in the Guide's DM, "Ask the Guide" in the palette)
- `apps/web/src/modules/chat/`: `PinnedAgents.tsx`, `pinned-agents-guide.test.ts` (the Guide first among the sidebar agents)
- `apps/web/src/app/onboarding/`: `OnboardingSteps.tsx` (Done offers the Guide when the team has no other agent)
- `apps/web/src/modules/dashboard/`: `SetupCard.tsx`
- `apps/web/src/modules/marketplace/`: `ItemPage.tsx`, `permissions.ts`, `builtin.messages.ts`
- `apps/web/src/app/`: `module-provided.tsx`

## D107: Built-in items update themselves; `get_setup_status` shows the caller's setup

- `catalog/agents/hive5-guide/0.2.0/`
- `packages/contracts/src/`: `org-setup.ts`
- `apps/server/src/modules/marketplace/`: `guide.ts`, `guide.test.ts`
- `apps/server/src/modules/agents/`: `setup-status.ts`, `context-routes.ts`, `tools/setup.ts`, `tools/shared.ts`, `tools.ts`, `run/tools.ts`, `index.ts`, `test/setup-status.test.ts`, `test/run-backends.test.ts`, `README.md`

## D108: A notification bell opens the Inbox; lists show a bounded page, never everything

- `preview-features.json` (`inbox` default on)
- `apps/web/src/`: `module-api.ts`, `shell.ts`, `lib/slots.ts`, `app/shell/TopBar.tsx` (slot `shell.topbar.end`)
- `apps/web/src/modules/dashboard/`: `InboxBell.tsx`, `inbox-bell.test.tsx`, `module.tsx`, `DashboardPage.tsx`, `activity.messages.ts`
- `apps/server/src/modules/dashboard/`: `inbox-api.test.ts`, `README.md`

## D109: The Guide's scheduled health check is an opt-in automation that writes to the author's DM

- `catalog/automations/hive5-health-check/0.1.0/`, `catalog/agents/hive5-guide/0.3.0/`, `catalog/automations/README.md`
- `packages/contracts/src/schemas/automations.ts` (`replyToOwnerDm`)
- `apps/server/src/modules/marketplace/`: `formats.ts` (`replyTo: { dm: "owner" }`), `guide.test.ts`, `starter-catalog.test.ts`
- `apps/server/src/modules/automations/`: `engine/actions.ts`, `catalog-bridge.ts`, `schemas.ts`, `types.ts`, `automations.test.ts`, `catalog-bridge.test.ts`, `README.md`
- `apps/web/src/modules/automations/`: `reply-target.ts`, `ReplyTargetPicker.tsx`, `AutomationEditor.tsx`, `logic.ts`, `reply-target.test.ts`

## D110: Agents propose an action; the person runs it with "Do it" under their own rights

- `packages/contracts/src/action-proposals.ts`
- `apps/server/src/modules/agents/`: `action-proposals.ts`, `migrations/296_agents_action_proposals.sql`, `tools/actions.ts`, `tools/shared.ts`, `tools.ts`, `run/tools.ts`, `context-routes.ts`, `test/action-proposals.test.ts`, `test/run-backends.test.ts`, `README.md`
- `apps/web/src/modules/agents/`: `ActionProposalCard.tsx`, `action-proposal.test.tsx`, `module.tsx`
- `catalog/agents/hive5-guide/0.4.0/`, `catalog/automations/hive5-health-check/0.2.0/`
- `apps/server/src/modules/marketplace/starter-catalog.test.ts`

## D111: The Guide can sit on the computer desktop as a movable companion, off by default

- `apps/desktop/src-tauri/`: `src/companion.rs`, `src/commands/companion.rs`, `src/commands/mod.rs`, `src/commands/tests.rs`, `src/ipc.rs`, `src/lib.rs`, `build.rs`, `permissions/main-window.toml`, `permissions/companion-window.toml`, `capabilities/companion.json`, `capabilities/default.json`, `tauri.conf.json`, `Cargo.toml`
- `apps/web/companion.html`, `apps/web/src/companion.tsx`, `apps/web/src/app/companion/`, `apps/web/vite.config.ts`
- `apps/web/src/platform/companion.ts`, `apps/web/src/platform/bindings.ts`
- `apps/web/src/app/settings/`: `GuideCompanionCard.tsx`, `companion.messages.ts`, `AppPanel.tsx`, `panels.ts`
- `apps/web/src/modules/agents/`: `GuideCompanionBridge.tsx`, `guide-companion.test.ts`, `module.tsx`
- `apps/desktop/README.md`

## D112: The Guide companion opens a small chat window; only Settings hides it

- `apps/desktop/src-tauri/`: `src/companion.rs`, `src/webview_guard.rs`, `src/commands/companion.rs`, `src/commands/mod.rs`, `src/commands/tests.rs`, `permissions/companion-window.toml`, `capabilities/default.json`, `capabilities/companion.json`
- `apps/web/src/platform/index.ts`, `apps/web/src/platform/companion.ts`, `apps/web/index.html`
- `apps/web/src/app/Shell.tsx`, `apps/web/src/app/onboarding/OnboardingGate.tsx`, `apps/web/src/app/companion/`, `apps/web/src/app/settings/companion.messages.ts`
- `apps/web/src/modules/agents/`: `GuideChatEntry.tsx`, `guide-chat-entry.test.tsx`, `GuideCompanionBridge.tsx`, `module.tsx`, `messages.ts`

## D113: Design v2: the Hive5 design system, Inter and JetBrains Mono, cool neutrals, the geometric agent bee and a rail plus section panel shell

- `apps/web/src/`: `styles.css`
- `apps/web/src/ui/`: `Avatar.tsx`, `AvatarStack.tsx`, `Badge.tsx`, `Button.tsx`, `Card.tsx`, `Choice.tsx`, `EmptyState.tsx`, `Input.tsx`, `LimitMeter.tsx`, `Tabs.tsx`, `index.ts`, `mascot-mood.css`, `avatar-stack.test.tsx`, `choice.test.tsx`, `mascots.test.tsx`
- `apps/web/src/lib/`: `agent-mood.test.tsx`
- `apps/web/src/app/companion/`: `CompanionApp.tsx`
- `apps/web/src/app/shell/` (point 1, 5, 7, PLQ-695): `Sidebar.tsx`, `menu-views.tsx`, `TopBar.tsx`, `BottomNav.tsx`, `OrgSwitcher.tsx`, `LimitMeters.tsx`, `nav.ts`, `layout.ts`, `frame.test.tsx`, `more-sheet.test.tsx`
- `apps/web/src/app/` (PLQ-695): `Shell.tsx`, `SettingsPage.tsx`, `UserMenu.tsx`, `notice-island/NoticeIsland.tsx`, `notice-island/NoticeIslandHeader.tsx`, `status-bar/StatusBar.tsx`, `shell-fixes.test.ts`
- `apps/web/src/` (PLQ-695): `module-api.ts` (`NavItem.useViews`, the views a section lists in its panel)
- `apps/web/src/modules/` (PLQ-695, section views): `dashboard/views.ts`, `agents/tabs.tsx`, `workflows/module.tsx`, `automations/views.ts`, `knowledge/views.ts`, `files/tabs.tsx`, `marketplace/tabs.tsx`, `chat/PinnedAgents.tsx` (agent rows replace the D71 tiles), `chat/module.tsx` (Home panel blocks)
- `apps/web/public/fonts/`: `OFL-inter.txt`, `OFL-jetbrains-mono.txt`
- `apps/web/package.json`, `NOTICE`, `AGENTS.md`, `docs/DESIGN.md`
- `apps/web/src/ui/` (PLQ-706, states): `EmptyState.tsx`, `ErrorState.tsx`, `Skeleton.tsx`, `Banner.tsx`, `AgentStateCard.tsx`, `Toast.tsx`, `List.tsx`, `states.test.tsx`
- `apps/web/src/app/` (PLQ-706, states): `ConnectionBanner.tsx`, `ServerContractBanner.tsx`, `ModuleOffPage.tsx`, `DeviceWait.tsx`, `notice-island/NoticeIslandBody.tsx`, `connection-banner.test.tsx`
- `apps/web/src/modules/agents/` (PLQ-706, agent can't run): `limit-pause-card.tsx`, `chain-brake-card.tsx`, `AgentsPage.tsx`
- `apps/web/src/modules/agents/` (PLQ-699, agent and run pages): `AgentPage.tsx`, `RunPage.tsx`, `ActivityView.tsx`, `agent/AgentHeader.tsx`, `agent/WorkHistory.tsx`, `run/RunHeader.tsx`, `run/RunHeaderParts.tsx`, `run/FactChip.tsx`, `review/ResultDiffView.tsx`, `ProseDiff.tsx`
- `apps/web/src/modules/marketplace/` (point 6, PLQ-712, item icon picker, no emoji): `item-icons.ts`, `IconPicker.tsx`, `components.tsx` (`ItemIcon`), `EditorParts.tsx`, `item-icons.test.tsx`

## D114: Empty states use the v2 icon pattern; plush bees only on sign-in, first run, onboarding, the desktop pet and the splash

- `apps/web/src/ui/`: `EmptyState.tsx` (`illustration` only for the brand moments), `List.tsx` (`ListEmpty`), `states.test.tsx`
- `apps/web/src/modules/` (PLQ-706, plush removed from empty states): `agents/AgentsPage.tsx`, `tasks/TasksPage.tsx`, `tasks/Board.tsx`, `workflows/WorkflowsPage.tsx`, `knowledge/DocsPage.tsx`, `marketplace/MarketplacePage.tsx`
- `apps/web/src/app/whats-new/`: `WhatsNewPage.tsx`
- `docs/DESIGN.md`

## D115: The Home composer is as wide as the page, always stays on Home and shows no payer label

- `apps/web/src/modules/dashboard/`: `AskAgentWidget.tsx`, `DashboardGrid.tsx`, `HomeGreeting.tsx`, `messages.ts`, `home.messages.ts`, `AskAgentWidget.test.tsx`
- `packages/contracts/src/dashboard.ts` (`DashboardSettings` without `askStay`)
- `apps/server/src/modules/dashboard/README.md`

## D117: New workflows use the current project; the Automations side panel lists your automations

- `apps/web/src/modules/workflows/`: `NewWorkflowDialog.tsx`, `DescribeWorkflowDialog.tsx`
- `apps/web/src/modules/automations/`: `panel.tsx`, `panel.test.tsx`

## D120: Agents are animated plush bees at 40 px and up; the Marketplace gets felt art

- `apps/web/src/ui/`: `Avatar.tsx` (plush by size, felt wings), `mascots.ts`, `mascot-mood.css`, `index.ts`, `mascots.test.tsx`
- `apps/web/src/lib/`: `agent-mood.test.tsx`
- `apps/web/src/modules/marketplace/`: `MarketplacePage.tsx` (`KindBanner`), `ItemCard.tsx` (hover)
- `apps/web/public/mascots/`, `apps/web/public/marketplace/`
- `docs/DESIGN.md`

## D121: One plain plush bee for agents without their own art; the Guide keeps its own bee, also on the desktop

- `apps/web/src/ui/`: `mascots.ts` (slug art over a catalog emoji, the plain bee), `Avatar.tsx` (`PlushMascot`), `index.ts`, `mascots.test.tsx`
- `apps/web/src/app/companion/`: `CompanionApp.tsx`, `companion-app.test.tsx`
- `apps/web/public/marketplace/`: `kind-automations.webp`, `kind-channel-templates.webp`

## D122: Agents are plush bees at every size; the app header is the app icon and Hive5

- `apps/web/src/ui/`: `Avatar.tsx` (plush at every size, still wings at `xs`), `mascot-mood.css` (`.mascot-still`), `mascots.test.tsx`, `avatar-stack.test.tsx`
- `apps/web/src/lib/`: `agent-mood.test.tsx`
- `apps/web/src/modules/agents/`: `AvatarPicker.tsx`, `avatar.messages.ts`, `avatar-picker.test.tsx`, `new-agent-dialog.test.tsx`
- `apps/web/src/app/shell/`: `OrgSwitcher.tsx` (app icon and Hive5), `Sidebar.tsx` (no logo tile), `frame.test.tsx`
- `apps/web/src/app/`: `brand/BrandPanel.tsx`, `whats-new/WhatsNew.tsx`, `Shell.tsx`

## D123: The Guide after onboarding, the app icon on the sign-in pages, the bell next to Search

- `apps/web/src/app/onboarding/`: `OnboardingSteps.tsx` (`DoneActions` prefers the Guide), `OnboardingHeader.tsx`
- `apps/web/src/app/brand/`: `AppIcon.tsx`, `BrandPanel.tsx`, `messages.ts`; `apps/web/src/app/`: `LoginPage.tsx`, `FirstRunPage.tsx`
- `apps/web/src/ui/`: `mascot-mood.css` (`flying`)
- `apps/desktop/src-tauri/src/`: `auth_done.html`, `auth_listener.rs`
- `apps/web/src/modules/chat/`: `channel/ChannelHeader.tsx`, `header-menu.tsx`, `menus.test.tsx`, `README.md`

## D124: Server git never reads agent-writable config; server runs keep their worktree

- `apps/server/src/modules/agents/`: `workspace-git.ts`, `review-git.ts`, `workspace.ts`, `worktree-cleanup.ts`, `reviews.ts`, `test/git-hardening.test.ts`, `README.md`
- `apps/server/src/core/`: `git-env.ts`

## D125: Sandboxes keep the user's program folders read-only

- `crates/hive5-core/src/`: `isolation.rs` (`protected_program_dirs`, `BinRoots`, `protection_layers`, `refuse_protected_path`, bwrap and Seatbelt specs), `seatbelt.rs` (deny rules), `daemon/start.rs`, `daemon/load.rs`, `daemon/egress.rs` (`Helpers.protected`), `agent/driver.rs`
- `apps/desktop/src-tauri/src/core/`: `paths.rs` (`program_dirs`, `in_session_writable_dir`), `tests.rs`

## D126: Release downloads are hosted on GitHub Releases

- `apps/landing/src/`: `downloads.ts`, `downloads.test.ts`, `worker.ts`; `apps/landing/`: `wrangler.toml`, `README.md`
- `packaging/`: `github-release.sh`, `core/release.sh`, `core/host-data.sh`, `arch/release.sh`
- `docs/RUNNER-VPS.md`

## D128: Limit meters show the used share, like the Claude account page

- `apps/web/src/ui/`: `LimitMeter.tsx`, `limit-meter.ts`, `messages.ts`
- `apps/web/src/app/`: `status-bar/format.ts`, `status-bar/StatusBar.tsx`, `status-bar/messages.ts`, `shell/LimitMeters.tsx`, `messages.ts`
- `apps/web/src/modules/agents/`: `limit-pause-card.tsx`, `guard.messages.ts`

## D129: Devices read the Claude plan limits themselves

- `crates/hive5-core/src/`: `provider_limits.rs`, `runner/client/session.rs`, `runner/mod.rs`, `daemon/mod.rs`, `rpc/methods/runner.rs`, `openrpc/runner.rs`
- `packages/contracts/src/`: `runner-protocol.ts`, `events.ts`, `providers.ts`; `packages/hive5-core-client/src/protocol.ts`
- `apps/server/src/modules/runners/`: `hub.ts`, `runtime.ts`, `server-features.ts`; `apps/server/src/modules/agents/`: `device-events.ts`, `providers.ts`

## D131: The landing page shows the current app and uses the v2 design system

- `apps/landing/`: `src/page.html`, `src/downloads.html`, `src/downloads.ts`, `src/downloads.test.ts`, `src/i18n/pl.ts`, `src/hero-video.css`, `build.ts`, `og/card.html`, `og/render.mjs`, `README.md`; `scripts/check-names.ts`
- `apps/landing/public/`: `fonts/` (Inter, JetBrains Mono and their OFL files), `site.webmanifest`, `_headers`, `img/og.jpg`

## D132: Workflows and Project rules follow the top bar project without a page picker

- `apps/web/src/modules/workflows/`: `WorkflowsPage.tsx`
- `apps/web/src/modules/knowledge/`: `RulesPage.tsx`, `CodePage.tsx` (Knowledge → Code search follows the top bar project, PLQ-798)

## D133: Chat messages stay out of the Inbox

- `packages/contracts/src/`: `inbox.ts`
- `apps/server/src/modules/dashboard/`: `inbox.ts`, `inbox-sources.ts`, `routes/access.ts`
- `apps/web/src/modules/dashboard/`: `inbox-logic.ts`, `InboxView.tsx`

## D134: Sign-up and sign-in with e-mail and password next to Google

- `apps/server/src/`: `password-cli.ts`; root `package.json` (`password:reset`)
- `apps/server/src/core/`: `config.ts`, `identity.ts`
- `apps/server/src/core/auth/`: `login-delay.ts`, `routes/kit.ts`, `routes/password.ts`, `routes/config.ts`
- `apps/server/test/`: `password-signup.test.ts`, `setup-password.test.ts`
- `apps/web/src/app/`: `LoginPage.tsx`; `apps/web/src/app/first-run/`: `PasswordSignupForm.tsx`, `errors.ts`, `messages.ts`
- `apps/web/src/lib/`: `auth.ts`
- `packages/contracts/src/`: `api.ts`, `api-responses.ts`, `server-messages.auth.en.ts`, `server-messages.auth.pl.ts`
- `docs/SELF-HOSTING.md`, `.env.example`

## D135: The status bar shows the load of every online machine on the account

- `crates/hive5-core/src/`: `host_metrics.rs`, `runner/client/session.rs`, `runner/client/mod.rs`
- `packages/contracts/src/`: `device-metrics.ts`, `runner-protocol.ts`
- `apps/server/src/modules/runners/`: `hub.ts`, `runtime.ts`, `server-features.ts`, `routes/load.ts`, `test/runners-load.test.ts`
- `apps/web/src/app/status-bar/`: `StatusBar.tsx`, `data.ts`, `format.ts`, `settings.ts`, `messages.ts`

## D139: Automations follow the top bar project

- `apps/web/src/modules/automations/`: `AutomationsPage.tsx`, `owner-avatar.test.tsx`

## D140: The Guide window shows only the messages and the composer

- `apps/desktop/src-tauri/`: `src/companion.rs`, `src/commands/companion.rs`, `src/commands/mod.rs`, `permissions/main-window.toml`
- `apps/web/src/platform/`: `companion.ts`, `index.ts`, `bindings.ts`
- `apps/web/src/app/`: `Shell.tsx`, `shell/compact-chrome.tsx`, `shell/guide-window.ts`, `shell/guide-window.test.ts`
- `apps/web/src/ui/Popover.tsx`
- `apps/web/src/modules/chat/`: `ChannelView.tsx`, `channel/ChannelHeader.tsx`, `channel/ChannelTabs.tsx`, `channel/ChannelFooter.tsx`, `components/Composer.tsx`, `channel/compact-chrome.test.tsx`
- `apps/web/src/modules/agents/`: `composer-tools.tsx`, `composer-context.tsx`, `composer-tools.test.tsx`

## D141: The landing page gets a polish pass: one hero call to action, a proof strip, pricing, a link footer

- `apps/landing/`: `src/page.html`, `src/i18n/pl.ts`, `README.md`

## D142: hive5-core has the same version number as the app

- `.github/workflows/`: `release.yml`
- `crates/hive5-core/`: `Cargo.toml`, `Cargo.lock`, `schema/hive5-core.openrpc.json`

## D146: The server agent runtime is removed

- `apps/server/src/`: `app.ts`
- `apps/server/src/core/`: `config.ts`
- `apps/server/src/modules/agents/`: `runner-choice.ts`, `providers.ts`, `review-parent.ts`, `workspace.ts`
- `apps/server/src/modules/agents/run/`: `routing.ts`, `backends/device.ts`
- `apps/server/src/modules/agents/test/`: `server-runtime-off.test.ts`, `server-results.test.ts`, `device-run.test.ts`
- `apps/server/test/`: `startup-log.test.ts`, `fake-device.ts`
- `apps/web/src/modules/agents/`: `SandboxBadge.tsx`
- `packages/contracts/src/`: `run-runner.ts`, `run-where.ts`
- `docker/`: `hive-entrypoint.sh`

## D147: No compatibility with versions older than the first release

- `packages/contracts/src/`: `server-contract.ts`, `runner-protocol.ts`, `release.ts`
- `scripts/compat-gates.test.ts`
- `apps/web/src/lib/server-contract.ts`
- `apps/server/src/modules/runners/`: `hub.ts`, `test/runners-v2.test.ts`
- `crates/hive5-core/`: `src/runner/mod.rs`, `src/runner/client/mod.rs`, `src/runner/client/session.rs`, `tests/runner.rs`

## D148: Skills reach device runs as read-only files of the session

- `apps/server/src/modules/agents/`: `skills.ts`, `run/backends/device.ts`, `test/device-run.test.ts`, `test/unit.test.ts`
- `packages/contracts/src/`: `runner-jobs.ts`, `runner-protocol.ts`
- `crates/hive5-core/`: `src/session_skills.rs`, `src/daemon/start.rs`, `src/runner/client/jobs.rs`, `tests/runner.rs`

## D149: Rules on device runs use the directory the device reports for the current session

- `packages/contracts/src/`: `working-directory.ts`, `permission-rules.ts`, `stop-rules.ts`
- `apps/server/src/modules/agents/`: `permission-rules.ts`, `stop-rules.ts`, `repo.ts`, `run/backends/device.ts`, `migrations/297_agents_session_cwd.sql`
- `apps/server/src/modules/agents/test/`: `permission-rules-repo.test.ts`, `device-reviews.test.ts`

## D174: Calmer screens: the rail and panel stay, repeated and secondary content folds away

- `apps/web/src/app/`: `shell/menu-views.tsx`, `shell/TopBar.tsx`, `shell/panel-groups.ts`, `SidebarFilters.tsx`
- `apps/web/src/modules/`: `agents/AgentCard.tsx`, `agents/agent/`, `tasks/TasksToolbar.tsx`, `tasks/TaskCard.tsx`, `tasks/TaskDrawer.tsx`, `workflows/WorkflowRow.tsx`, `workflows/GateRulesCard.tsx`, `automations/panel.tsx`, `knowledge/tree.tsx`, `marketplace/ItemCard.tsx`

## D167: Signing and the image tags run in the `release` environment

- `.github/workflows/`: `release.yml`

## D168: Desktop releases are built without secrets and signed in a separate job

- `.github/workflows/`: `release.yml`
- `scripts/`: `desktop-release-manifest.ts`, `desktop-release-manifest.test.ts`
- `packaging/core/`: `release.sh`, `Dockerfile`

## D159: The server container trusts `X-Forwarded-For` only from its gateway and runs with fewer privileges

- `docker/`: `hive-entrypoint.sh`
- `deploy/compose.yml`, `docker-compose.yml`, `apps/landing/public/compose.yml`
- `scripts/entrypoint-trust-proxy.test.ts`, `apps/landing/src/compose.test.ts`

## D161: Changing the password signs out everything else, API tokens too

- `apps/server/src/core/`: `identity.ts`, `auth/sessions.ts`, `auth/routes/change-password.ts`, `routes/me.ts`
- `apps/server/src/modules/a2a/`: `tokens.ts`, `test/token-password-change.test.ts`
- `apps/server/test/`: `change-password.test.ts`
- `apps/web/src/app/settings/PasswordSection.tsx`

## D154: Only its owner turns an automation on, and it starts only the owner's workflows

- `apps/server/src/modules/automations/`: `owner-consent.ts`, `service.ts`, `engine.ts`, `engine/actions.ts`, `routes.ts`, `catalog-bridge.ts`, `migrations/625_automations_owner_consent.sql`, `owner-consent.test.ts`
- `apps/server/src/modules/marketplace/service/`: `install.ts`, `settings.ts`
- `packages/contracts/src/events.ts`
- `apps/web/src/modules/automations/AutomationEditor.tsx`

## D169: Images from other hosts are links, and the server sends a content security policy

- `apps/server/src/`: `app.ts`, `core/security-headers.ts`, `modules/chat/attachment-routes.ts`
- `apps/server/test/`: `security-headers.test.ts`
- `apps/web/src/`: `ui/external-images.ts`, `ui/Markdown.tsx`, `modules/chat/components/MessageBody.tsx`

## D165: The device token travels encrypted and only to the server it was paired with

- `crates/hive5-core/`: `src/runner/address.rs`, `src/runner/mod.rs`, `src/runner/pairing.rs`, `src/cli/runner.rs`, `tests/pair.rs`, `tests/runner.rs`
- `apps/desktop/src-tauri/src/core/`: `settings.rs`, `rpc.rs`, `tests.rs`

## D166: The desktop app asks in a native window before a terminal, a pairing or an SSH host

- `apps/desktop/src-tauri/src/`: `confirm.rs`, `i18n.rs`, `commands/hive5_core.rs`, `commands/vps.rs`, `commands/tests.rs`

## D150: A password sign-up needs the token of the invite

- `apps/server/src/core/`: `invites.ts`, `identity.ts`, `routes/invites.ts`, `migrations/040_core_invite_tokens.sql`
- `apps/server/src/core/auth/routes/`: `password.ts`, `google.ts`, `config.ts`
- `apps/server/src/modules/a2a/`: `tokens.ts`, `test/token-password-change.test.ts`
- `apps/server/test/`: `password-signup.test.ts`, `invites.test.ts`
- `apps/web/src/app/`: `OrgInvites.tsx`, `LoginPage.tsx`, `FirstRunPage.tsx`; `apps/web/src/app/first-run/`: `invite-token.ts`, `PasswordSignupForm.tsx`, `PasswordLoginForm.tsx`
- `apps/web/src/platform/`: `index.ts`
- `packages/contracts/src/`: `api.ts`, `schemas/core.ts`

## D153: Marketplace updates: installer or admin, and never wider access without the agent's owner

- `packages/contracts/src/`: `marketplace-permissions.ts`, `agent-pending-access.ts`
- `apps/server/src/modules/marketplace/`: `service/install.ts`, `service/deps.ts`, `installation-updates.test.ts`, `guideline-permissions.test.ts`, `migrations/305_marketplace_guideline_approval.sql`
- `apps/server/src/modules/agents/`: `catalog-agent.ts`, `pending-access.ts`, `migrations/212_agents_pending_access.sql`
- `apps/server/src/modules/automations/`: `catalog-bridge.ts`, `integrations.test.ts`
- `apps/web/src/modules/agents/`: `PendingAccessCard.tsx`

## D163: A sandboxed session never writes the CLI configuration of the device

- `crates/hive5-core/src/`: `agent_config.rs`, `agent/driver.rs` (`config_access`), `isolation.rs` (bwrap and Seatbelt specs), `seatbelt.rs` (config deny rule)
- `crates/hive5-core/tests/`: `config_folder.rs`

## D151: A personal API token never decides for a person or widens autonomy

- `apps/server/src/core/auth/`: `guards.ts` (`requirePersonInApp`)
- `apps/server/src/modules/agents/`: `routes.ts`, `template-agent.ts`, `autonomy-routes.ts`, `limit-routes.ts`, `learning.ts`, `action-proposals.ts`, `worktree-cleanup.ts`, `permission-rules-routes.ts`, `egress.ts`, `plan-routes.ts`
- `apps/server/src/modules/workflows/routes/`: `approvals.ts`, `steps.ts`, `gate-rules.ts`, `definition-settings.ts`
- `apps/server/src/modules/`: `chat/routes/message-actions.ts`, `team/index.ts`, `knowledge/routes/memories.ts`
- `apps/server/test/`: `api-token-decisions.test.ts`

## D155: Integrations and server-read repositories reach only public hosts and listed folders

- `apps/server/src/core/`: `net-guard.ts`, `app-fetch.ts`, `repo-sources.ts`, `project-repos.ts`, `config.ts`, `connection-test.ts`
- `apps/server/src/modules/knowledge/code/`: `git.ts`, `sync.ts`, `search.ts`
- `apps/server/src/modules/agents/`: `review-push.ts`, `project-delete.ts`
- `apps/server/src/modules/apps/`: `runtime.ts`, `outbound.test.ts`
- `apps/server/test/repo-sources.test.ts`

## D160: Remote A2A tasks and approval titles follow the run content rule

- `apps/server/src/modules/a2a/`: `task-access.ts`, `routes.ts`
- `apps/server/src/modules/agents/`: `approvals.ts`, `lessons.ts`, `refusal-lesson.ts`, `routes.ts`, `permission-rules-routes.ts`, `access.ts`
- `apps/web/src/modules/agents/ApprovalCard.tsx`

## D157: A2A clients use tokens for one agent; general API tokens are phased out there

- `apps/server/src/modules/a2a/`: `tokens.ts`, `token-routes.ts`, `server.ts`, `index.ts`, `migrations/853_a2a_scoped_tokens.sql`
- `apps/web/src/modules/a2a/TokensDialog.tsx`
- `packages/contracts/src/a2a.ts`

## D152: An agent memory from anyone but the owner is a suggestion

- `apps/server/src/modules/agents/`: `lessons.ts` (`saveRunMemory`), `tools/memory.ts`, `prompt.ts`, `run/prompt-input.ts`, `service.ts` (`announceMemorySuggestion`), `test/unit.test.ts`
- `apps/server/src/modules/knowledge/`: `routes/memories.ts`, `service/memories.ts`, `migrations/706_knowledge_memory_suggested_change.sql`, `knowledge.test.ts`
- `apps/web/src/modules/agents/`: `AgentMemoryCard.tsx`
- `packages/contracts/src/`: `agent-learning.ts`, `knowledge.ts`

## D156: A run without a working sandbox is refused unless the device's operator allows it

- `crates/hive5-core/src/`: `isolation.rs`, `config.rs`, `types.rs`, `runner/sandbox.rs`, `runner/client/jobs.rs`
- `crates/hive5-core/tests/`: `runner.rs`
- `apps/landing/`: `public/runner.sh`, `src/installers.test.ts`
- `apps/web/src/modules/runners/`: `sandbox.messages.ts`, `sandbox.test.tsx`
- `packaging/core/`: `test-runner-sh.sh`

## D158: Auto and prefix rules save questions, they are not isolation

- `packages/contracts/src/`: `shell-code-execution.ts`, `autonomy.ts`, `permission-rules.ts`
- `apps/web/src/modules/agents/guard.messages.ts`
- `crates/hive5-core/src/agent/policy.rs`

## D170: Only the payer continues work that stopped at a limit

- `apps/server/src/modules/agents/`: `payer-decision.ts`, `limit-routes.ts`, `chain-brake.ts`, `flow-budget.ts`, `limit-pause.ts`
- `apps/web/src/modules/agents/`: `limit-pause-card.tsx`, `chain-brake-card.tsx`, `flow-budget.tsx`
- `apps/web/src/modules/dashboard/`: `logic.ts`

## D171: Failed sign-ins delay the client that made them, not the account

- `apps/server/src/core/auth/`: `login-delay.ts`, `routes/password.ts`, `routes/change-password.ts`, `routes/kit.ts`
- `apps/server/test/`: `password-signup.test.ts`, `change-password.test.ts`

## D173: Motion for things that move in space, CSS tokens for the rest

- `apps/web/src/ui/`: `springs.ts`, `SelectionMark.tsx`, `arrivals.ts`, `RollingNumber.tsx`, `Badge.tsx`, `Tabs.tsx`, `NavTabs.tsx`
- `apps/web/src/app/`: `shell/section-entrance.ts`, `shell/Sidebar.tsx`, `shell/menu-views.tsx`, `Shell.tsx`
- `apps/web/src/modules/chat/components/`: `MessageList.tsx`
- `apps/web/src/modules/tasks/`: `card-motion.ts`, `Board.tsx`
- `apps/web/src/`: `main.tsx`, `companion.tsx`
- `apps/landing/src/`: `page.html`

## D175: RUSTSEC-2026-0724 is accepted for zbus 5 until the Tauri plugins move to zbus 6

- `deny.toml`
- `apps/desktop/src-tauri/Cargo.lock`

## D176: A step blocked on the payer waits in "Needs you" for the payer, who alone tries it again

- `apps/server/src/modules/workflows/`: `payer-block.ts`, `payer-block.test.ts`, `routes/steps.ts`, `engine/runner-holds.ts`
- `apps/web/src/modules/workflows/run/`: `PayerBlocked.tsx`
- `apps/web/src/modules/dashboard/`: `logic.ts`, `DecisionsWidget.tsx`
- `packages/contracts/src/`: `payer.ts`

## D177: One count for "waiting for you", one setup card on Home

- `packages/contracts/src/`: `dashboard.ts` (`waitingDecisions`), `dashboard.test.ts`
- `apps/web/src/app/`: `status-bar/StatusBar.tsx`, `status-bar/data.ts`, `status-bar/messages.ts`, `next-waiting.ts`, `GlobalShortcuts.tsx`, `shell/Sidebar.tsx`, `shell/menu-views.tsx`, `shell/BottomNav.tsx`
- `apps/web/src/modules/dashboard/`: `SetupCard.tsx`, `onboarding.ts`, `DashboardGrid.tsx`, `DecisionsWidget.tsx`, `views.ts`, `InboxBell.tsx`
- `apps/web/src/modules/runners/`: `DeviceSetup.tsx`
- `apps/server/src/modules/dashboard/`: `inbox-sources.ts`

## D178: A prebuilt server image is published, without Anthropic's proprietary packages

- `apps/server/`: `Dockerfile`, `package.json`
- `plugins/claude/0.1.1/`: `agent-sdk.ts`, `index.ts`, `session.ts`
- `plugins/claude/test/`: `without-agent-sdk.test.ts`
- `scripts/`: `check-server-image.ts`, `check-server-image.test.ts`
- `.github/workflows/`: `release.yml`, `ci.yml`

## D179: The workflow run page opens on the result and the next action; the diagram is its second view

- `apps/web/src/modules/workflows/`: `RunPage.tsx`, `module.tsx`
- `apps/web/src/modules/workflows/run/`: `RunOverview.tsx`, `RunNow.tsx`, `StepList.tsx`, `StepOutput.tsx`, `RunDiagram.tsx`, `run-attention.ts`, `run-edge-routes.ts`, `run-payer.ts`
- `apps/server/src/modules/workflows/`: `step-executors.ts`, `participants.ts`, `engine/core.ts`
- `packages/contracts/src/`: `workflows.ts`, `schemas/workflows.ts`

## D180: GitHub triggers for checks, reviews and conflicts: once per commit, and never on an automation's own work

- `plugins/github/0.2.1/`: `feedback.ts`, `followups.ts`, `requirements.ts`, `extensions.ts`
- `apps/server/src/modules/automations/`: `loop-guard.ts`, `engine.ts`, `integrations.ts`, `catalog.ts`, `migrations/630_automations_feedback_subject.sql`
- `apps/web/src/modules/automations/`: `trigger-events.ts`, `trigger-events.messages.ts`, `TriggerProblems.tsx`

## D182: A project environment runs on a device only after its owner allowed exactly these commands

- `apps/server/src/modules/runners/`: `environments.ts`, `environments-repo.ts`, `routes/environments.ts`, `migrations/830_runners_environments.sql`, `test/runners-environments.test.ts`
- `apps/web/src/modules/runners/`: `environments.ts`, `ProjectEnvironments.tsx`, `EnvironmentConsents.tsx`, `EnvironmentCommands.tsx`, `RunEnvironmentCard.tsx`
- `crates/hive5-core/src/`: `environment/`, `runner/client/environment.rs`, `cli/env.rs`
- `packages/contracts/src/`: `environments.ts`

## D183: The Agents page starts with the work: waiting for a person, working, stuck, then the catalog

- `apps/server/src/modules/agents/`: `work.ts`, `access.ts` (`levelsWithoutPrivilege`), `test/work.test.ts`
- `apps/web/src/modules/agents/`: `AgentsPage.tsx`, `AgentsAtWork.tsx`, `at-work.ts`, `AgentGroups.tsx`, `AgentCard.tsx`, `Realtime.tsx`
- `packages/contracts/src/schemas/agent-work.ts`

## D184: An agent may bring its own pull request to green: per person and project, off by default, three attempts

- `apps/server/src/modules/automations/`: `pr-fix/adopt.ts`, `pr-fix/feedback.ts`, `pr-fix/limit-share.ts`, `pr-fix/loop.ts`, `pr-fix/prompt.ts`, `pr-fix/routes.ts`, `pr-fix/store.ts`, `pr-fix/view.ts`, `loop-guard.ts`, `engine.ts`, `migrations/635_automations_pr_fix.sql`, `pr-fix.test.ts`
- `apps/server/src/modules/agents/`: `run-commits.ts`, `reviews.ts`, `runner-choice.ts`, `migrations/293_agents_run_heads.sql`
- `apps/server/src/modules/integrations-github/`: `pull-reads.ts`, `failed-log.ts`, `client.ts`
- `apps/web/src/modules/automations/pr-fix/`: `PrFixCard.tsx`, `PrFixSwitch.tsx`
- `packages/contracts/src/`: `pr-fix.ts`

## D185: The release gate opens with an evidence pack; an agent's word is a claim, never proof

- `apps/server/src/modules/workflows/evidence/`: `status.ts`, `criteria.ts`, `report.ts`, `record.ts`, `ci.ts`, `pack.ts`, `add.ts`, `files.ts`, `config.ts`
- `apps/server/src/modules/workflows/routes/`: `evidence.ts`
- `apps/server/src/modules/agents/`: `result-version.ts`
- `apps/web/src/modules/workflows/evidence/`: `EvidencePack.tsx`, `ProofItem.tsx`, `AddProofDialog.tsx`
- `packages/contracts/src/`: `evidence.ts`
- `catalog/`: `workflows/feature-delivery/0.1.1`, `agents/qa-tester/0.1.1`, `skills/test-strategy/0.1.1`

## D186: Factory results: what counts, from when, and who sees it

- `packages/contracts/src/`: `factory-results.ts`
- `apps/server/src/modules/workflows/results/`: `figures.ts`, `load.ts`, `recording.ts`, `tracker.ts`
- `apps/server/src/modules/workflows/`: `routes/results.ts`, `engine/complete.ts`, `engine/gates.ts`, `engine/revision.ts`
- `apps/server/src/modules/agents/`: `workflow-run-facts.ts`
- `apps/server/src/modules/integrations-github/`: `pull-request.ts`
- `apps/web/src/modules/workflows/`: `ResultsTab.tsx`, `results-logic.ts`, `results.messages.ts`

## D187: Repository readiness says only what a program checked, and a person starts every fix

- `apps/server/src/modules/readiness/`
- `apps/web/src/modules/readiness/`
- `apps/server/src/modules/integrations-github/`: `repo-reader.ts`, `client.ts`
- `apps/server/src/modules/runners/`: `environments-repo.ts`, `migrations/840_runners_environment_outcomes.sql`
- `packages/contracts/src/`: `readiness.ts`, `server-messages.repositories.en.ts`, `server-messages.repositories.pl.ts`

## D188: A person merges a run's pull request from Hive5; nothing else can

- `apps/server/src/modules/workflows/`: `merge/`, `routes/pull-requests.ts`, `migrations/550_workflows_merges.sql`
- `apps/server/src/modules/integrations-github/`: `merges.ts`, `client.ts`
- `apps/server/src/modules/agents/`: `workflow-run-facts.ts`
- `apps/web/src/modules/workflows/pull-request/`
- `packages/contracts/src/`: `pull-request-merge.ts`, `services/github.ts`, `server-messages.merge.en.ts`, `server-messages.merge.pl.ts`

## D189: An agent may look at the running application in an empty browser; its screenshots are a claim

- `crates/hive5-core/src/`: `browser/`, `runner/client/browser.rs`
- `packages/contracts/src/`: `browser-check.ts`
- `apps/server/src/modules/runners/`: `browser.ts`, `browser-asks.ts`, `environments-repo.ts`, `migrations/845_runners_environment_browser.sql`
- `apps/server/src/modules/agents/`: `tools/browser.ts`, `run-mcp.ts`
- `apps/server/src/modules/workflows/`: `evidence/browser.ts`, `evidence/browser-store.ts`, `evidence/status.ts`, `migrations/555_workflows_browser_checks.sql`
- `apps/web/src/modules/`: `workflows/evidence/BrowserChecks.tsx`, `runners/ProjectEnvironments.tsx`, `runners/EnvironmentCommands.tsx`
- `catalog/`: `agents/qa-tester/0.1.2`

## D190: "Needs you" is a work screen: what blocks the most work first, details read-only beside the list

- `packages/contracts/src/`: `dashboard.ts` (`waitingByGroup`, `waitingInOrder`, `blockedWork`), `dashboard.test.ts`
- `apps/server/src/modules/workflows/`: `blocked-work.ts`, `payer-block.ts`, `dashboard.ts`, `needs-you.test.ts`
- `apps/web/src/modules/dashboard/`: `NeedsView.tsx`, `needs/`, `DecisionsWidget.tsx`
- `apps/web/src/modules/workflows/`: `needs/`, `evidence/EvidencePack.tsx`
- `apps/web/src/modules/agents/`: `DecisionDetails.tsx`, `review/RunDiff.tsx`
- `apps/web/src/`: `lib/needs-return.ts`, `app/NeedsReturnWatcher.tsx`, `app/next-waiting.ts`

## D191: Work stream: an approved plan runs as ordinary workflow runs, and a dependent task waits for the merge

- `packages/contracts/src/`: `work-streams.ts`, `server-messages.streams.en.ts`, `server-messages.streams.pl.ts`
- `apps/server/src/modules/workflows/streams/`: `core.ts`, `advance.ts`, `actions.ts`, `plan.ts`, `prompts.ts`, `definitions.ts`, `store.ts`, `view.ts`, `dashboard.ts`
- `apps/server/src/modules/workflows/`: `routes/streams.ts`, `results/tracker.ts`, `migrations/560_workflows_streams.sql`
- `apps/web/src/modules/workflows/streams/`

## D192: The stage of a task is read from its workflow and pull request, never typed

- `apps/server/src/modules/workflows/`: `stages/`, `routes/task-stages.ts`, `merge/store.ts`, `service.ts`
- `apps/server/src/modules/agents/`: `task-facts.ts`
- `apps/server/src/modules/tasks/`: `link-info.ts`, `routes/tasks.ts`
- `apps/web/src/modules/workflows/task/`
- `apps/web/src/modules/tasks/`: `TaskDrawer.tsx`, `TaskCard.tsx`, `drawer-sections.tsx`, `format.ts`
- `packages/contracts/src/`: `task-stages.ts`, `agents-v3.ts`, `schemas/tasks.ts`, `services/workflows.ts`

## D193: After a deploy: healthy, regression or not certain, from Sentry

- `apps/server/src/modules/workflows/`: `deploy/`, `routes/deploy-checks.ts`, `migrations/570_workflows_deploy_checks.sql`
- `apps/server/src/modules/integrations-sentry/`: `client.ts`, `releases.ts`, `service.ts`
- `apps/web/src/modules/workflows/deploy-check/`
- `packages/contracts/src/`: `deploy-check.ts`, `services/sentry.ts`, `server-messages.deploy.en.ts`, `server-messages.deploy.pl.ts`

## D194: A live preview has its own origin, and the device's owner opens each one

- `apps/server/src/modules/runners/`: `preview/`, `routes/previews.ts`, `routes/socket.ts`, `settings.ts`
- `apps/server/src/`: `core/host-gate.ts`, `core/auth/guards.ts` (`isSessionActive`), `app.ts`
- `crates/hive5-core/src/runner/client/`: `preview.rs`, `server.rs`, `session.rs`
- `packages/contracts/src/`: `preview.ts`, `runner-protocol.ts`, `core-contract.ts`
- `apps/web/src/modules/runners/`: `RunPreview.tsx`, `OpenPreviews.tsx`, `previews.ts`

## D195: The server, not the CLI, lets a Hive5 tool with side effects run: one approval, one call

- `apps/server/src/modules/agents/`: `run/tool-gate.ts`, `run/tools.ts`, `run/gates.ts`, `run-mcp.ts`, `runtime-repo.ts`, `refuse-and-continue.ts`, `migrations/290_agents_approval_used.sql`
- `apps/server/src/modules/agents/test/`: `run-mcp-approval.test.ts`

## D196: Without a sandbox, a Claude agent asks before it reads outside its working directory

- `crates/hive5-core/src/agent/`: `read_scope.rs`, `policy.rs`, `claude.rs`
- `crates/hive5-core/src/daemon/mod.rs`

## D197: The transcript in a task is for people who may read the conversation

- `apps/server/src/modules/tasks/`: `repo.ts`, `prompt.ts`, `conversation-access.test.ts`
- `apps/server/src/modules/tasks/service/`: `conversation.ts`, `runs.ts`
- `apps/server/src/modules/workflows/`: `conversation-text.ts`, `store.ts`
- `apps/server/src/modules/workflows/engine/`: `core.ts`, `start.ts`, `revision.ts`
- `apps/server/src/modules/agents/tools/`: `tasks.ts`
- `apps/server/src/modules/automations/`: `repo.ts`
- `apps/web/src/modules/tasks/`: `drawer-sections.tsx`
- `packages/contracts/src/`: `tasks.ts`

## D198: The Arch package says it is a pacman install, and such an install has no in-app update

- `packaging/arch/`: `PKGBUILD`, `test.sh`
- `apps/desktop/src-tauri/src/`: `install_source.rs`, `updates.rs`, `commands/shell.rs`
- `apps/web/src/platform/`: `index.ts`
- `apps/web/src/app/`: `settings/AppPanel.tsx`, `ServerContractBanner.tsx`

## D199: The open live preview button is to the left of the search

- `apps/web/src/`: `app/shell/TopBar.tsx`, `module-api.ts`, `lib/slots.ts` (slot `shell.topbar.before-search`)
- `apps/web/src/modules/runners/`: `module.tsx`, `OpenPreviews.tsx`

## D200: The agent run page has two full-width tabs, one next step and one message field

- `packages/contracts/src/`: `run-prompt.ts`
- `apps/web/src/modules/agents/`: `RunPage.tsx`, `format.ts`, `continue-run.tsx`
- `apps/web/src/modules/agents/run/`: `RunHeader.tsx`, `NextStep.tsx`, `RunWork.tsx`, `RunDetails.tsx`, `RunMessage.tsx`, `use-run-view.ts`, `use-run-changes.ts`, `page.messages.ts`
- `apps/web/src/modules/agents/review/`: `ResultReviewPanel.tsx`, `WorktreePanel.tsx`, `DiffComments.tsx`, `use-diff-mode.tsx`
- `apps/web/src/modules/runners/`: `RunEnvironmentCard.tsx`, `RunPreview.tsx`
- `apps/server/src/modules/agents/`: `continue-run.ts`, `reviews.ts`, `work.ts`; `apps/server/src/modules/tasks/service/`: `runs.ts`; `apps/server/src/modules/dashboard/`: `inbox-sources.ts`

## D201: A server stop before the device got the job: the run waits and starts by itself, once

- `apps/server/src/modules/agents/`: `runner.ts`, `run/backends/device.ts`, `run-mcp.ts`, `repo.ts`
- `apps/server/src/modules/runners/`: `hub.ts`, `test/runners-restart.test.ts`

## D204: Without a sandbox, a Codex agent sees only its run, and asks to go outside

- `crates/hive5-core/src/agent/`: `codex_reads.rs`, `codex.rs`, `read_scope.rs`
- `crates/hive5-core/src/runner/`: `sandbox.rs`
- `crates/hive5-core/src/daemon/mod.rs`
- `crates/hive5-core/tests/`: `codex.rs`, `codex_real.rs`, `fake_responses_api.py`

## D205: The Claude CLI does not open files named with `@` in a message by itself

- `crates/hive5-core/src/`: `agent/policy.rs` (`NO_FILE_MENTIONS`), `daemon/start.rs`, `daemon/load.rs`, `judge.rs`

## D206: The run page: tabs right under the header, and code on a phone's first screen

- `apps/web/src/modules/agents/`: `RunPage.tsx`, `run/Fold.tsx`, `run/tab-position.test.tsx`
- `apps/web/src/modules/agents/review/`: `ResultReviewPanel.tsx`, `DiffComments.tsx` (`PageFileList`), `CodeReview.tsx`, `use-phone.ts`

## D207: A task card has a thin bar with the stages of its work along the bottom edge

- `apps/web/src/modules/workflows/`: `task/StageBar.tsx`, `task/api.ts`, `module.tsx`
- `apps/web/src/modules/tasks/`: `TaskCard.tsx`
- `apps/web/src/`: `module-api.ts`, `lib/slots.ts` (slot `task.card.edge`)
- `apps/server/src/modules/workflows/`: `stages/load.ts`, `routes/task-stages.ts`
- `packages/contracts/src/`: `task-stages.ts`

## D208: Calmer Home, Inbox and Marketplace: one line while all is fine, three items per category

- `apps/web/src/modules/dashboard/`: `HomeFold.tsx`, `CountersWidget.tsx`, `DashboardPage.tsx`, `LimitsWidget.tsx`, `RecapWidget.tsx`, `InboxView.tsx`, `logic.ts`, `recap.ts`
- `apps/web/src/modules/marketplace/`: `MarketplacePage.tsx`, `ItemCard.tsx`

## D209: Advanced parts are folded, and a screen does not say the same thing twice

- `apps/web/src/modules/agents/`: `FormSections.tsx`, `AdvancedSections.tsx`, `FoldTitle.tsx`, `WhereFields.tsx`, `GuardsField.tsx`, `AgentForm.tsx`
- `apps/web/src/modules/tasks/`: `TaskDrawer.tsx`, `drawer-sections.tsx`, `format.ts`
- `apps/web/src/modules/workflows/`: `task/TaskProgressTop.tsx`, `task/TaskResult.tsx`, `run/StepOutput.tsx`, `run/StepDetails.tsx`, `config/form-parts.tsx`, `config/ActionForm.tsx`
- `apps/web/src/modules/automations/`: `AutomationDetail.tsx`, `detail/DefinitionPanel.tsx`
- `apps/web/src/`: `ui/InsertVariable.tsx`, `ui/Disclosure.tsx`, `ui/Input.tsx`, `module-api.ts` (`TaskTopSlotProps`)

## D210: A wizard for a new project, and the project settings in tabs

- `apps/web/src/ui/`: `Wizard.tsx`
- `apps/web/src/app/`: `CreateProjectDialog.tsx`, `EditProjectDialog.tsx`, `project-draft.ts`, `project-fields.tsx`, `unsaved-parts.tsx`, `use-integration-states.ts`
- `apps/web/src/app/project-wizard/`: `ProjectWizard.tsx`, `RepositoryStep.tsx`, `DoneStep.tsx`, `use-project-setup.ts`
- `apps/web/src/modules/agents/`: `ProjectAutonomyStep.tsx`
- `apps/web/src/`: `module-api.ts`, `lib/slots.ts` (slots `project.settings.repositories`, `project.settings.integrations`, `project.autonomy`)

## D211: A new automation is made in three steps: When, What, Check

- `apps/web/src/modules/automations/`: `AutomationEditor.tsx`, `automation-wizard.test.tsx`
- `apps/web/src/modules/automations/editor/`: `use-automation-wizard.tsx`, `SetupWizard.tsx`, `AutomationForm.tsx`, `CheckStep.tsx`, `AdvancedFold.tsx`, `VariableField.tsx`, `steps.ts`, `variables.ts`, `use-draft.ts`

## D212: Settings have 17 panels made of sections, long lists fold, and the overview shows what applies now

- `apps/web/src/`: `module-api.ts` (`SettingsSection`), `shell.ts`, `ui/Disclosure.tsx`
- `apps/web/src/app/`: `SettingsPage.tsx`, `modules.ts`, `feature-modules.ts`, `ExperimentalPanel.tsx`, `ModulesPanel.tsx`, `NotificationsSettings.tsx`, `palette-data.ts`, `shell/nav.ts`
- `apps/web/src/app/settings/`: `panels.ts`, `panels.test.ts`, `core-sections.tsx`, `use-settings-tab.ts`, `SettingsSections.tsx`, `SettingsOverview.tsx`, `SectionValue.tsx`, `SettingsHeading.tsx`
- `apps/web/src/modules/{agents,automations,a2a,tailscale,knowledge,runners,team,workflows}/`: `module.tsx`, `settings-values.ts`
- `apps/web/src/modules/automations/`: `IntegrationsPanel.tsx`, `IntegrationView.tsx`, `IntegrationState.tsx`
- `apps/web/src/modules/agents/`: `stop-rules.tsx`
- `apps/web/src/modules/chat/components/`: `NotificationSettingsCard.tsx`
- `catalog/skills/hive5-product-guide/0.1.1/`

## D213: GitHub and Sentry are connected in five steps: Token, Test, Projects, Events, Done

- `apps/web/src/modules/automations/`: `IntegrationsPanel.tsx`, `IntegrationView.tsx`, `api.ts`
- `apps/web/src/modules/automations/connect/`: `IntegrationWizard.tsx`, `ConnectionSteps.tsx`, `ProjectsStep.tsx`, `EventsStep.tsx`, `DoneStep.tsx`, `use-connect.ts`, `use-integration-wizard.tsx`, `services.ts`

## D214: A wizard sets agent safety for the organization: Careful, Balanced or Custom

- `apps/web/src/modules/agents/safety/`: `presets.ts` (the values), `model.ts` (compare, apply, follow changes of others), `use-safety-setup.ts` (read and save), `use-exceptions.ts`, `SafetyWizard.tsx`, `ReviewStep.tsx`, `safety-wizard.test.tsx`
- `apps/web/src/modules/agents/`: `chain-brake-settings.tsx`, `chain-limits-fields.tsx`, `egress.tsx`

## D215: A marketplace update keeps what a person edited on the automation

- `apps/server/src/modules/automations/`: `catalog-merge.ts`, `catalog-bridge.ts`, `repo.ts`, `migrations/640_automations_catalog_base.sql`, `catalog-merge.test.ts`, `catalog-install.test.ts`

## D216: The "…" menu of a screen is in the top bar, left of the search

- `apps/web/src/app/`: `shell/PageBar.tsx` (`PageMenu`), `publish-menu.tsx`, `module-provided.tsx`
- `apps/web/src/modules/`: `dashboard/DashboardPage.tsx`, `agents/AgentGroups.tsx`, `agents/agent/AgentHeader.tsx`, `chat/header-menu.tsx`, `canvas/ChannelCanvasDock.tsx`, `workflows/RunPage.tsx`
- `apps/web/src/modules/workflows/editor/`: `EditorToolbar.tsx`, `VersionsDialog.tsx`

## D217: A new automation opens in a dialog

- `apps/web/src/modules/automations/`: `new-automation.ts`, `NewAutomationHost.tsx`, `NewAutomationRoute.tsx`, `editor/NewAutomationDialog.tsx`, `editor/use-automation-wizard.tsx`
- `apps/web/src/ui/`: `Dialog.tsx` (Escape closes an open menu first)

## D218: Work streams, agent runs and automations have their "…" menu in the top bar too

- `apps/web/src/modules/`: `workflows/streams/StreamPage.tsx`, `agents/run/RunHeader.tsx`, `automations/AutomationDetail.tsx`

## D219: Tasks come before Agents in the main menu

- `apps/web/src/modules/tasks/module.tsx`, `apps/web/src/modules/agents/module.tsx` (`order`)

## D220: A link, value or action is on a screen once

- `apps/web/src/modules/`: `tasks/TaskDrawer.tsx`, `tasks/drawer-sections.tsx`, `workflows/task/TaskProgressTop.tsx`, `workflows/ChatGateCard.tsx`, `knowledge/DocInspector.tsx`, `automations/AutomationDetail.tsx`, `dashboard/RecapWidget.tsx`, `team/MemberTable.tsx`
- `apps/web/src/`: `ui/List.tsx` (`ListSection` without a title), `app/settings/`

## D221: The splash is a calm mark, and a swarm of bees on the first start and after an update

- `apps/web/index.html` (which splash), `apps/web/public/splash/`, `apps/web/vite.config.ts` (the version in the page)
- `apps/web/src/`: `lib/boot.ts` (`announceConnecting`), `app/App.tsx`

## D222: The mark puts itself together in the swarm splash too

- `apps/web/public/splash/splash.js` (`assemble`)

## D223: The rail shows names, and the status bar is calmer

- `apps/web/src/app/`: `shell/Sidebar.tsx`, `shell/menu-views.tsx`, `status-bar/`

## D224: Larger text, more room and a smooth primary button

- `apps/web/src/styles.css` (tokens, `btn-primary`)

## D225: Home has one list of what waits, and All tasks works without a project

- `apps/web/src/modules/dashboard/`: `DashboardGrid.tsx`, `DecisionsWidget.tsx`, `WorkingNow.tsx`, `RecapWidget.tsx`, `HomeFold.tsx`
- `apps/web/src/modules/tasks/`: `AllTasks.tsx`, `TasksPage.tsx`, `TaskDrawer.tsx`, `use-task-route.ts`

## D226: Agents are calm cards, a run has a human title, and system messages line up

- `packages/contracts/src/run-prompt.ts` (`runDisplayTitle`, `workflowStepTitle`)
- `apps/server/src/modules/`: `workflows/executors/step-setup.ts` (`stepRunContext`), `agents/routes.ts`, `dashboard/inbox-sources.ts`
- `apps/web/src/modules/agents/`: `AgentCard.tsx`, `SessionsSidebar.tsx`, `sessions.ts`
- `apps/web/src/modules/chat/`: `components/message/SimpleRows.tsx`, `appearance/appearance.css`

## D227: One look of lists and page headers

- `apps/web/src/ui/`: `List.tsx`, `Card.tsx` (`PageHeader`)
- `apps/web/src/modules/`: `workflows/WorkflowsPage.tsx` (`RunningNow`), `workflows/RunsList.tsx`, `workflows/WorkflowRow.tsx`, `automations/AutomationList.tsx`, `automations/flow-sentence.ts`, `files/FileParts.tsx`, `chat/people/PeoplePage.tsx`, `dashboard/InboxView.tsx`

## D228: Review is a section of its own, and fixed rules choose what a person looks at first

- `apps/server/src/modules/agents/`: `review-rules.ts` (the rules), `review-brief.ts` (brief, marks, queue, Home decisions), `review-routes.ts`, `migrations/225_agents_review_marks.sql`
- `packages/contracts/src/review-brief.ts`
- `apps/web/src/modules/agents/review/page/`: `ReviewQueue.tsx`, `ReviewPage.tsx`, `KeyChanges.tsx`, `ReviewFooter.tsx`
- `apps/web/src/`: `modules/workflows/evidence/ReviewEvidence.tsx`, `module-api.ts` (`phonePlacement`, slot `agents.review.evidence`), `app/shell/nav.ts`

## D229: Review answers questions on the spot, and another agent may add to it but not take away

- `apps/server/src/modules/agents/`: `review-talk.ts` (questions, second opinions), `review-talk-routes.ts`, `review-opinion.ts` (prompt and findings), `reading-order.ts`, `review-rule-proposal.ts`, `run/live.ts` and `run/gates.ts` (read-only runs), `migrations/226_agents_review_talk.sql`
- `apps/server/src/modules/workflows/`: `document-review/`, `routes/document-review.ts`, `gates.ts` (`gateComment`)
- `packages/contracts/src/`: `review-talk.ts`, `review-brief.ts`, `document-review.ts`
- `apps/web/src/modules/agents/review/page/`: `Questions.tsx`, `Opinions.tsx`, `AllCode.tsx`, `RuleProposal.tsx`
- `apps/web/src/modules/workflows/document-review/`
- `catalog/workflows/feature-delivery/0.1.2/`, `catalog/skills/prd-writing/0.1.1/`

## D230: Review shows how the flow changes and a recording of the steps, both as the word of an agent

- `apps/server/src/modules/agents/`: `tools/flow.ts`, `review-flow.ts` (request, link check), `review-source.ts` (shared with D229), `migrations/228_agents_review_flows.sql`
- `apps/server/src/modules/runners/browser-asks.ts`, `apps/server/src/modules/workflows/evidence/browser.ts`, `apps/server/src/modules/workflows/migrations/557_workflows_browser_recordings.sql`
- `crates/hive5-core/src/browser/`: `recording.rs`, `webm.rs`, `page.rs` (`film`)
- `packages/contracts/src/`: `review-flow.ts`, `browser-check.ts`
- `apps/web/src/modules/`: `agents/review/page/FlowChanges.tsx`, `workflows/evidence/BrowserChecks.tsx`
- `catalog/agents/qa-tester/0.1.3/`, `catalog/agents/implementer/0.1.1/`

## D231: The status bar shows one value per item, "Pays you" is gone, and edit pages follow D216

- `apps/web/src/app/`: `status-bar/format.ts` (`worthShowing`), `status-bar/StatusBar.tsx`, `status-bar/LoadItem.tsx`, `shell/PageBar.tsx` (`FormBar`)
- `apps/web/src/modules/`: `workflows/run/run-payer.ts` (`mine`), `agents/run/RunHeaderParts.tsx`, `workflows/RunPage.tsx`

## D232: The primary button is felt again

- `apps/web/src/styles.css` (`btn-primary`, `--honey-felt`)

## D233: Home shows the apps that can be connected

- `apps/web/src/app/`: `shell/HomeApps.tsx`, `use-integration-states.ts` (`useIntegrationApps`)

## D234: A project shows only the Linear projects chosen in its settings

- `apps/server/src/modules/integrations-linear/`: `routing.ts` (`chosenLinearProjects`, `hiddenInProject`), `sync.ts`, `apply.ts`, `bridge.ts` (`projectChanged`)
- `apps/server/src/modules/tasks/`: `migrations/417_tasks_source_hidden.sql`, `service/tasks.ts` (`setHidden`)
- `apps/web/src/`: `app/LinearProjectsField.tsx`, `app/project-draft.ts`, `modules/tasks/logic.ts`, `modules/tasks/TasksToolbar.tsx`
- `plugins/linear/0.1.1/`: `client.ts` (`listProjects`)

## D235: More motion on the board, on workflow diagrams and in lists

- `apps/web/src/ui/`: `list-motion.ts` (`useListMotion`), `ghost.ts`
- `apps/web/src/modules/tasks/`: `card-motion.ts`, `LiftedCard.tsx`, `lane-collision.ts`
- `apps/web/src/modules/workflows/`: `EdgeMotion.tsx`, `graph-entrance.ts`, `workflows.css`, `editor/use-leaving-steps.ts`

## D236: One menu instead of the rail and the section panel

- `apps/web/src/app/shell/`: `Sidebar.tsx`, `MainMenu.tsx`, `MenuFoot.tsx`, `MenuWarnings.tsx`, `SettingsMenu.tsx`, `menu-views.tsx`, `nav.ts` (`menuGroups`), `layout.ts`, `TopBar.tsx`
- `apps/web/src/`: `app/status-bar/` (`variant="menu"`), `app/GlobalShortcuts.tsx`, `lib/shortcuts.ts`, `platform/index.ts` (`onOpenSettings`), `ui/NavTabs.tsx`, `modules/tasks/TaskViewTabs.tsx`, `styles.css` (`--font-sans`, `.menu-surface`)
- `apps/desktop/src-tauri/src/`: `tray.rs`, `i18n.rs`

## D237: A runner on a server is updated from the app, with signed releases

- `apps/landing/public/runner.sh`
- `packaging/core/create-signing-key.sh`
- `packaging/core/release.sh`
- `packaging/core/test-runner-sh.sh`
- `crates/hive5-core/src/runner/self_update.rs`
- `packages/contracts/src/device-update.ts`
- `apps/server/src/modules/runners/releases.ts`
- `apps/server/src/modules/runners/updates.ts`
- `apps/server/src/modules/runners/routes/updates.ts`
- `apps/web/src/modules/runners/DeviceUpdate.tsx`

## D238: The steps of an agent open, its status line moves, and decided rows fold away

- `apps/web/src/modules/agents/`: `ToolData.tsx`, `tool-data.ts` (`toolsByRow`, `readableInput`), `ActivityView.tsx` (`Row`)
- `apps/web/src/modules/agents/run/RunStatusLine.tsx`, `apps/web/src/ui/RollingLine.tsx`
- `apps/web/src/modules/dashboard/decided-rows.ts`

## D239: The device runs named commands on a result and records how they ended

- `crates/hive5-core/src/command_check/mod.rs`
- `crates/hive5-core/src/command_check/copy.rs`
- `crates/hive5-core/src/review_git.rs` (`write_verified_copy`)
- `crates/hive5-core/src/runner/client/command_check.rs`
- `packages/contracts/src/command-check.ts`
- `apps/server/src/modules/runners/command-checks.ts`
- `apps/server/src/modules/runners/environments-repo.ts` (`environmentFingerprint`, `checksOfRun`)
- `apps/server/src/modules/agents/version-files.ts`
- `apps/server/src/modules/workflows/evidence/commands.ts`
- `apps/server/src/modules/workflows/evidence/command-store.ts`
- `apps/server/src/modules/workflows/evidence/status.ts`
- `apps/web/src/modules/workflows/evidence/CommandChecks.tsx`
- `apps/web/src/modules/runners/ProjectEnvironments.tsx`
