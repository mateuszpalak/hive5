# Server module: `automations`

**Owner:** the `automations` module agent. Work only inside `apps/server/src/modules/automations/` (and
`apps/web/src/modules/automations/` for the UI). Shared files (core, contracts, plugin-sdk, shell) are
read-only for module agents — see `docs/ARCHITECTURE.md`.

## Scope
Automatyzacje/rutyny (PLAN §9): wyzwalacze cron (croner) / webhook / event wewnętrzny (subskrypcja `ctx.bus.onAny`), akcje: agent, workflow, zadanie, wiadomość; historia przebiegów, „brak zmian” bez spamu; pętla Sentry → zadanie → workflow bugfix.

## Contract
- Entry: `index.ts` exporting `register(ctx: ModuleContext)` (types from `../../sdk.ts`).
  The module is skipped until `index.ts` exists.
- Routes: `ctx.app` is mounted at **`/api/automations`**.
- Migrations: `migrations/NNN_automations_<opis>.sql`, numbers **600-699**.
- Services: provides `automations` (AutomationsService) — interfaces in `packages/contracts/src/services.ts`.
- Events: `automation.*` from `HiveEventMap` (`packages/contracts/src/events.ts`); add new ones with
  `declare module '@hive/contracts'` inside this module.
- Web: /automations; nav Automatyzacje (40).
- Tests: `*.test.ts` next to the code, using `createTestApp({ modules: ['automations'] })` from
  `apps/server/test/helpers.ts`.

## Implementation notes
- Files: `engine.ts` (matching, dedupe, action pipeline, "brak zmian"), `schedule.ts` (croner, presets, slot claim),
  `filter.ts` / `template.ts` (`{{path | default}}`), `integrations.ts` (app runtime; settings via the marketplace
  when loaded, else sealed in `automation_integrations`), `webhooks.ts` (`POST /api/plugins/:slug/webhook?org=`),
  `catalog-bridge.ts` (installed `catalog/automations/*` → automations), `routes.ts`, `service.ts`.
- Extra service methods (declaration merging in `types.ts`): `createAutomation`, `getAutomation`, `listAutomations`,
  `runNow`, `appTools(orgId, slugs?)`, `runAppAction(orgId, 'github.comment', input)`, `listAppActions`.
- Events: `automation.updated`, `automation.run.started`, `automation.run.finished`, `automation.deleted` (audience org);
  failures send a `notification` to the owner.
- "No changes": agent answer `[[brak-zmian]]` (or action `noChangesMarker`), duplicate dedupe key, empty message →
  run status `no_changes`, nothing posted; consecutive scheduled no-change runs collapse (`repeatCount`).

## Reliability (v2)

- **Schedule catch-up** (`catchup.ts`, `engine.catchUp/catchUpAll`): ticks missed while the server was
  down or asleep — in `(max(last_fired_slot, schedule_anchor), now − 90 s]` — follow
  `trigger.catchUp`: `skip`, `once` (default: one run, `payload.catchUp = { policy, missed, … }`) or
  `all` (each tick in order, max 24, runs awaited one by one). Runs on boot and every 60 s
  (watchdog). Every handled tick is claimed (`claimSlot`), so it is idempotent across instances.
  `schedule_anchor` resets when an automation is (re-)enabled or its trigger changes (no replay of a
  disabled period / an old schedule). A tick skipped because the previous run is still running is
  claimed too.
- **Polling** (`polling.ts`, table `automation_pollers`): integrations without a public webhook URL.
  Integration-wide (`PUT /integrations/:slug/polling {enabled, intervalSeconds}`, admin;
  `POST /integrations/:slug/poll` = „Sprawdź teraz”) — polled events feed every webhook automation
  of the app with webhook-identical names/payloads (`payload.via = 'poll'`), or per automation with a
  `poll` trigger (`{ kind:'poll', source, event, intervalSeconds, params?, dedupeKey?, filter? }`,
  runs with `triggerKind: 'poll'`; `GET /:id` → `poll` state, `POST /:id/poll`). Plugins (≥ 1.1.0)
  expose `pollers[id] = { events, defaultIntervalSeconds, poll(ctx, {cursor, params}) }`; the first
  poll only records a baseline; the cursor is persisted; failures back off exponentially (max 1 h);
  `automation.poll.updated` events. A 15 s loop claims due pollers with a lease (`FOR UPDATE SKIP LOCKED`).
  Set `HIVE_AUTOMATIONS_BACKGROUND=0` to disable the loop and the catch-up watchdog (tests).
- **Webhook ⇄ poll dedupe** (`automation_seen_events`): events carry `payload.dedupeKey` (same format
  from both channels). The poller drops keys already seen; a webhook whose key the poller delivered
  first starts nothing. `automation_integration_activity` records the last webhook delivery.
- **Integration status**: `IntegrationSummary.delivery = { mode: webhook | polling | webhook+polling |
  none, webhook: { configured, lastAt, … }, polling: { supported, enabled, intervalSeconds, pollers[] } }`.
- **Integration list** (`GET /integrations`, Ustawienia → Integracje): only apps installed in the org
  (marketplace installations, plus legacy `automation_integrations` rows with sealed secrets, or every
  row when the marketplace module is absent). Apps merely present in `plugins/` are installed from the
  Marketplace „Aplikacje” tab. An installed app whose plugin is missing stays listed with
  `available: false` (state taken from the installation) so its settings are not silently hidden.
- **create_task reuse**: a create_task `dedupeKey` is task-level now (no longer the run dedupe key):
  `tasks.createTaskDeduped` returns the open task with that key → a comment „Zdarzenie wystąpiło
  ponownie…” is added, the step and run end as `no_changes` (later actions are skipped, so no second
  workflow); once the task is done, the next event creates a new task.
- `run_workflow` starts runs idempotently (`idempotencyKey: automation:<runId>:<action>:<workflowId>`).
- `checkAppAction(orgId, action, input, key)` — plugin `actionChecks` for workflow crash recovery.

Migration `603_automations_reliability.sql`. Tests: `reliability.test.ts`.

## v3 (PLAN §15.1 p.3b, p.12)

- **Run provenance** (`provenance.ts`, migration `604_automations_provenance.sql`,
  `automation_runs.provenance`): manual → `user` (owner authority only when the owner runs it; an
  admin running someone else's automation is a third person), schedule → `schedule` (trusted),
  webhook / poll → `webhook` (`sourceId = <source>:<event>`), event → `event`. Shown in the run
  history (Przyczyna, „bez uprawnień właściciela”).
- **Least privilege:** a run without the owner's authority passes `context.provenance` with
  `onBehalfOfOwner: false` to `run_agent` (and forces the `server` runner — never the owner's device)
  and `StartWorkflowRunInput.provenance` to `run_workflow` (the workflow's agent steps inherit the
  restriction). The agents module gives such runs the least-privileged identity.
- **`ciChecks(orgId, { repo?, ref?, pullNumber?, projectId?, repoId? })`** (`ci-checks.ts`): GitHub check
  runs + commit statuses of a commit (or a PR's head) with the org's GitHub token, merged by name;
  `configured: false` without an enabled GitHub integration. Used by workflow gates with required CI
  checks. Without `repo`, a project repository `repoId` (PLQ-457; it must be in the org and, with
  `projectId`, in that project) names the GitHub repository, then the project's primary one.
- **Webhook → project repository (PLQ-457, D36):** `Integrations.withProject` sets `projectId` and
  `repoId` from the payload's GitHub `repo` or Sentry `sentryProject` (`project_repos.github_repo` /
  `sentry_project`, primary repositories first). A plugin-given `projectId` is kept (only a
  repository of that project fills `repoId`); a plugin-given `repoId` is always dropped. Sentry
  projects no repository names fall back to `projects.settings.sentryProject` (project only).
  `run_agent` and `create_task` use the payload's `repoId` when it belongs to their project.
