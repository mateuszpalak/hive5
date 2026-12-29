# Server module: `automations`

**Owner:** the `automations` module agent. Work only inside `apps/server/src/modules/automations/` (and
`apps/web/src/modules/automations/` for the UI). Shared files (core, contracts, plugin-sdk, shell) are
read-only for module agents. See `docs/ARCHITECTURE.md`.

## Scope
Automations/routines (PLAN §9): cron (croner) / webhook / internal event triggers (subscription `ctx.bus.onAny`), actions: agent, workflow, task, message; run history, "no changes" without spam; the Sentry → task → bugfix workflow loop.

## Contract
- Entry: `index.ts` exporting `register(ctx: ModuleContext)` (types from `../../sdk.ts`).
  The module is skipped until `index.ts` exists.
- Routes: `ctx.app` is mounted at **`/api/automations`**.
- Migrations: `migrations/NNN_automations_<opis>.sql`, numbers **600-699**.
- Services: provides `automations` (AutomationsService): interfaces in `packages/contracts/src/services/automations.ts`,
  and the `appAutomations` port (`emitTrigger`, `isOn`) the `apps` module calls upward (D100).
- Layer 5 in `hive/service-layers` (D95, D100): calls `apps`, `chat`, `agents`, `tasks` and `workflows` down.
- Events: `automation.*` from `HiveEventMap` (`packages/contracts/src/events.ts`); add new ones with
  `declare module '@hive/contracts'` inside this module.
- Web: /automations; nav Automations (40).
- Tests: `*.test.ts` next to the code, using `createTestApp({ modules: ['apps', 'automations'] })` from
  `apps/server/test/helpers.ts`.

## Implementation notes
- **Run workflow without a task (D104):** the action never creates a task. A workflow that needs one fails the
  action with the workflows start error; the editor options carry `needsTask` and the web editor offers "Add Create task".
- Files: `engine.ts` (matching, dedupe, action pipeline; action handlers in `engine/actions.ts`, "no changes" in `engine/shared.ts`), `schedule.ts` (croner, presets, slot claim),
  `filter.ts` (`$regex` runs in the shared regex worker, never on the event loop: 100 ms per match, 250 ms per filter, then it does not match) / `template.ts` (`{{path | default}}`), `integrations.ts` (the Settings → Integrations summaries: the
  `apps` summary plus the delivery part, webhook activity and pollers; `setPolling`),
  `catalog-bridge.ts` (installed `catalog/automations/*` → automations), `catalog-file.ts` (reads and fills in such a file;
  `settingsStillMissing` shortens `configMissing` when the automation itself is saved, PLQ-953), `routes.ts`, `service.ts`.
- Extra service methods (declaration merging in `types.ts`): `createAutomation`, `getAutomation`, `listAutomations`,
  `runNow`.
- **Apps runtime (D100):** app plugins (settings, secrets, tools, actions, project mapping, the webhook route
  `POST /api/plugins/:slug/webhook`) belong to the required `apps` module. The `/api/automations/integrations*`
  routes stay here with the same paths and answers and call `services.apps`; polling loads the app through
  `apps.load` and maps payloads through `apps.withProject`.
- Events: `automation.updated`, `automation.run.started`, `automation.run.finished`, `automation.deleted` (audience org);
  failures send a `notification` to the owner.
- "No changes": agent answer `[[brak-zmian]]` (or action `noChangesMarker`), duplicate dedupe key, empty message →
  run status `no_changes`, nothing posted; consecutive scheduled no-change runs collapse (`repeatCount`).
- `run_agent` with `replyToOwnerDm` posts the answer in the DM between the automation's owner and the agent (`chat.ensureDirectChannel`) and runs in that DM's context (D109, D11).

## Owner consent (D154)

- An automation runs on its owner's account, so only the owner turns it on (`owner-consent.ts`). When
  somebody else (an admin, or a change of marketplace settings or version) sets it up or changes what
  runs (owner, trigger, actions, project, dedupe key, device), it goes off and the owner gets a
  notification. Others can still rename it, turn it off, delete it, or take it over as the new owner.
- By hand, somebody else runs only an automation that is on; `POST /:id/run` allows 30 calls a minute.
- `automation_runs.owner_id` (migration 625) is the person the run ran for. Only that person reads the
  payload and the output; admins get status, error and timing (`redactRun`), as in the agents module.
- An automatic start (`run_workflow`, `create_task` with `startWorkflowId`) uses only a workflow whose
  author is the automation owner, because the author pays (D9). A run by hand is paid by the owner.
- A run that waits for a device does not start while the automation is off.

## Reliability (v2)

- **Schedule catch-up** (`catchup.ts`, `engine.catchUp/catchUpAll`): ticks missed while the server was
  down or asleep (in `(max(last_fired_slot, schedule_anchor), now − 90 s]`) follow
  `trigger.catchUp`: `skip`, `once` (default: one run, `payload.catchUp = { policy, missed, … }`) or
  `all` (each tick in order, max 24, runs awaited one by one). Runs on boot and every 60 s
  (watchdog). Every handled tick is claimed (`claimSlot`), so it is idempotent across instances.
  `schedule_anchor` resets when an automation is (re-)enabled or its trigger changes (no replay of a
  disabled period / an old schedule). A tick skipped because the previous run is still running is
  claimed too.
- **Polling** (`polling.ts`, table `automation_pollers`): integrations without a public webhook URL.
  Integration-wide (`PUT /integrations/:slug/polling {enabled, intervalSeconds}`, admin;
  `POST /integrations/:slug/poll` = "Check now"): polled events feed every webhook automation
  of the app with webhook-identical names/payloads (`payload.via = 'poll'`), or per automation with a
  `poll` trigger (`{ kind:'poll', source, event, intervalSeconds, params?, dedupeKey?, filter? }`,
  runs with `triggerKind: 'poll'`; `GET /:id` → `poll` state, `POST /:id/poll`). Plugins
  expose `pollers[id] = { events, defaultIntervalSeconds, poll(ctx, {cursor, params}) }`; the first
  poll only records a baseline; the cursor is persisted; failures back off exponentially (max 1 h);
  `automation.poll.updated` events. A 15 s loop claims due pollers with a lease (`FOR UPDATE SKIP LOCKED`).
  Set `HIVE_AUTOMATIONS_BACKGROUND=0` to disable the loop and the catch-up watchdog (tests).
- **Webhook ⇄ poll dedupe** (`automation_seen_events`): events carry `payload.dedupeKey` (same format
  from both channels). The poller drops keys already seen; a webhook whose key the poller delivered
  first starts nothing. `automation_integration_activity` records the last webhook delivery.
- **Integration status**: `IntegrationSummary.delivery = { mode: webhook | polling | webhook+polling |
  none, webhook: { configured, lastAt, … }, polling: { supported, enabled, intervalSeconds, pollers[] } }`.
- **Integration list** (`GET /integrations`, Settings → Integrations): only apps installed in the org
  (marketplace installations, plus legacy `automation_integrations` rows with sealed secrets, or every
  row when the marketplace module is absent). Apps merely present in `plugins/` are installed from the
  Marketplace "Apps" tab. An installed app whose plugin is missing stays listed with
  `available: false` (state taken from the installation) so its settings are not silently hidden.
- **Marketplace updates (D153)**: when someone who is neither the automation's owner nor an admin updates its installation or
  its settings and that changes the trigger, project or actions, the automation is turned off until its owner turns it on
  (`catalog-bridge.ts`).
- **Marketplace updates keep edits (D215)**: `automations.catalog_base` is what the catalog gave last (migration 640). An
  update or saved settings compare it with the automation field by field (`catalog-merge.ts`): an edited field stays, an
  untouched one follows. A setting somebody just chose replaces the edited value of its field, never an edited text. Rows
  from before get their base at server start, from the installed version and its settings.
- **create_task reuse**: a create_task `dedupeKey` is task-level now (no longer the run dedupe key):
  `tasks.createTaskDeduped` returns the open task with that key → a comment "The event occurred
  again…" is added, the step and run end as `no_changes` (later actions are skipped, so no second
  workflow); once the task is done, the next event creates a new task.
- `run_workflow` starts runs idempotently (`idempotencyKey: automation:<runId>:<action>:<workflowId>`).

Migration `603_automations_reliability.sql`. Tests: `reliability.test.ts`.

## v3 (PLAN §15.1 p.3b, p.12)

- **Run provenance** (`provenance.ts`, migration `604_automations_provenance.sql`,
  `automation_runs.provenance`): manual → `user` (owner authority only when the owner runs it; an
  admin running someone else's automation is a third person), schedule → `schedule` (trusted),
  webhook / poll → `webhook` (`sourceId = <source>:<event>`), event → `event`. Shown in the run
  history (Cause, "without owner authority").
- **Least privilege:** a run without the owner's authority passes `context.provenance` with
  `onBehalfOfOwner: false` to `run_agent` and `StartWorkflowRunInput.provenance` to `run_workflow`
  (the workflow's agent steps inherit the restriction). The agents module gives such runs the
  least-privileged identity.
- **Where automatic starts run (PLQ-574, D60 b2 with b1, a1).** Migration
  `612_automations_run_where.sql`: `automations.run_where` (null = any online device of the owner;
  an agent action pinned to a device keeps it), run statuses `waiting` / `blocked` with
  `automation_runs.runner_hold` (`RunnerHold`), and a waiting run keeps its dedupe key. An automatic
  start (`needsUnattendedRunner`: a `run_agent` action and `isUnattendedProvenance`) is placed
  before any action runs: `resolveRunRunner` (start `unattended`, queue `workflow`) through
  `unattendedRunnerOf` with the owner's devices; only a device with a working
  sandbox and the network restriction (b1); no owner authority as before (D5).
  The action's own `runner` is ignored (D65): a start by hand runs on the owner's preferred device.
  No device: the run is `waiting` (24 h; `runner.device.changed` online → `resumeWaiting` runs
  it) or `blocked` (the owner gets a Notice Island notification, kind `approval`). Missed schedule
  occurrences fold into the waiting run (`repeat_count`, `runnerHold.coalesced`). The watchdog
  (every minute) turns passed deadlines into `blocked` (`timeout`, `expireWaiting`). A new owner does
  not move the device (`device_unavailable` until someone picks again; `runWhere` is checked against
  the owner only when it is sent).
- **App settings and project mapping ports (D97, moved to `apps` by D100):** `appSettings(orgId, app)` gives another module
  an app's effective settings (marketplace, else the sealed row); `registerAppMapping(mapping)` lets
  an integration module add, per app, the derived project mapping to the settings the plugin sees
  (`withMapping`), the project and repository of a webhook / poll payload (`withProject`) and a check
  of a settings patch (`checkSettingsPatch`). Automations itself knows no app: it always drops a
  plugin-given `repoId` and hands the payload to the registered mapping. GitHub and Sentry are
  mapped by `integrations-github` and `integrations-sentry`; CI checks and GitHub access moved there
  too. `run_agent` and `create_task` use the payload's `repoId` when it belongs to their project.

## GitHub feedback triggers and the loop guard (PLQ-907, D180)

- An app event can carry `deliverOnce: true` (its `dedupeKey` starts runs once per org, also after a run that failed or
  found nothing to do) and `feedback: { subject, kind: 'commit' | 'comment', at, byAgentAccount }`. The app sets both, never the sender.
- `loop-guard.ts` runs before an automatic start: an automation that can change code does not start on a commit (or on a
  comment by an account an agent may use) from the time in which work started by feedback on the same `subject` was going on,
  and starts at most 5 times per subject in 24 hours. The skipped start is a `no_changes` run with `output.reason`
  `own_effect` or `feedback_limit`. A start by hand is not guarded.
- `delivery.problems` in the integration summary: webhook events, permissions (`webhook.problems` of the app) and a newer app
  version that the triggers need.
- Events an app emits later (`ctx.emit`) get the project mapping and reach `integration.event` like webhook deliveries.

## Automatic pull request fixes (PLQ-908, D184)

- `pr-fix/loop.ts` listens to `integration.event` (not to the triggers: the guard above skips an agent's own push) and to
  `agent.run.finished`. A sweep every 15 s wakes the rows whose `wake_at` has passed, so everything survives a restart.
- States: `waiting` (15 s, to collect feedback) → `fixing` → `checking` → `green`, or `needs_person`, `stopped`, `closed`.
  `store.claimAttempt` is the only place that starts an attempt: one conditional update plus a unique index.
- `adopt.ts` decides whether a pull request is an agent's and whether its payer switched the fixes on. `agents.workAtCommit`
  answers from commits Hive5 recorded, never from text on GitHub.
- `pr-fix/prompt.ts` quotes the feedback as data and reads the `HIVE5_FIX F<n> ...` lines of the answer.
- Routes: `GET /pr-fixes?taskId|runId|workflowRunId`, `GET|PUT /pr-fixes/switch`, `POST /pr-fixes/:id/close` (payer or admin).
- `output.reason` `pr_fix`: an automation that can change code was skipped because the fixes handle the feedback.
- Known gaps: reviews are found by event only (a delivery lost by GitHub is not looked up), and a pull request whose fixes
  were stopped or closed is not taken up again. If the agent pulls a commit that a person pushed during the attempt and ends
  on it without a commit of its own, the attempt counts as its push (the prompt forbids pulling; the attempt limit still holds).

## Turned off in an org (PLQ-641, D86)

The module is optional. While an org admin has it off: `/api/automations/*` (Settings → Integrations
included) answers 404 `module_off`; no trigger starts a run in the org (`emitTrigger`, bus events,
polls, schedule ticks); `POST /api/plugins/<app>/webhook` answers 404 `module_off` after the signature
check and processes nothing. Schedule ticks and missed ticks are claimed and dropped, and a skipped
poller's cursor is cleared, so turning the module on again replays nothing: schedules resume from
now and the first poll only sets a new baseline. Runs that already run finish. The marketplace
alias `/webhooks/<app>/<orgId>` still accepts deliveries for core listeners of `integration.event`
(tasks' Linear bridge, worktree cleanup, code index); only its automation triggers are dropped.
Integration settings stay readable by other modules (`apps.appSettings`, used by `integrations-github` for
GitHub access and CI checks; app tools), because they belong to the required `apps` module (D100). The webhook
route of `apps` asks this module through the `appAutomations` port (`isOn`); without the port it answers
404 `module_off` too.
