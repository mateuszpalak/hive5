# catalog/automations: the `automation.json` format

Automation = a trigger + a list of actions (PLAN §9). References to agents and workflows are **slugs**
(the catalog is shared by organizations); project and channel identifiers are given by the user when
turning the automation on (`settings`).

```jsonc
{
  "schemaVersion": 1,
  "trigger": { "kind": "webhook", "source": "sentry", "event": "issue.created", "filter": { "issue.level": ["error", "fatal"] } },
  "settings": [
    { "key": "projectId", "label": "Project", "type": "project", "required": true }
  ],
  "actions": [
    { "id": "task", "kind": "create_task", "projectId": "{{settings.projectId}}", "title": "Error: {{trigger.payload.issue.title}}", "dedupeKey": "sentry:{{trigger.payload.issue.id}}" },
    { "kind": "run_workflow", "workflowSlug": "bugfix-sentry", "context": { "taskId": "{{actions.task.task.id}}" } }
  ]
}
```

Validation: `automationFileSchema` in `apps/server/src/modules/marketplace/formats.ts`.

## Triggers (`trigger.kind`)

| kind | fields | example |
|---|---|---|
| `schedule` | `cron` (croner syntax, 5 fields), `timezone` (default `Europe/Warsaw`) | `"0 9 * * *"`: every day at 9:00; `"0 9 * * 1-5"`: weekdays |
| `webhook` | `source` (app slug), `event` (e.g. `pull_request.opened`, `issue.created`), `filter?` | events from `POST /api/plugins/<app>/webhook?org=<orgId>` (alias `POST /webhooks/<app>/<orgId>`) |
| `event` | `event` (internal, e.g. `task.created`, `chat.message.created`), `filter?` | events from `HiveEventMap` |

`filter`: an object `path in the payload → value` (equality) or `→ [values]` (any of the list);
all conditions must hold. The webhook payload is the plugin's normalized payload
(e.g. GitHub: `{ repo, pr: { number, title, url, author, draft, … }, projectId? }`,
Sentry: `{ issue: { id, shortId, title, url, level, culprit, count, userCount, firstSeen, … }, projectId? }`).

## Actions (`actions[].kind`)

| kind | fields |
|---|---|
| `run_agent` | `agentSlug`, `instruction`, `replyTo?: { channelId } \| { dm: "owner" }` (where to post the reply: a channel, or the DM between the automation's owner and the agent, D109; empty = nowhere), `noChangesMarker?` (a reply starting with it = "no changes", nothing is posted) |
| `run_workflow` | `workflowSlug`, `context?` (among others `taskId`, `projectId`, `inputs`) |
| `create_task` | `projectId`, `title`, `description?`, `priority?`, `labels?`, `assignee?: { kind: user\|agent, slugOrId }`, `dedupeKey?` (an open task with this key is reused instead of creating a duplicate) |
| `post_message` | `channelId`, `body` |

Every action can have an `id`; its result is available in later actions as `{{actions.<id>.…}}`
(`create_task` → `actions.<id>.task`, `run_agent` → `actions.<id>.result`, `run_workflow` → `actions.<id>.run`).

## Variables

`{{trigger.payload.*}}`, `{{trigger.event}}`, `{{settings.<key>}}`, `{{actions.<id>.*}}`, `{{now}}` (ISO).
Every `{{settings.x}}` must be declared in `settings` (the validator checks it).

## `settings`

`{ key, label, type: project | channel | string | number | boolean, required?, help?, default? }`:
the form shown when turning the automation on.

## Automations in the catalog

- **sentry-bugfix**: Sentry `issue.created` → task "Verify the cause and fix: …" (dedupe by issue id) → workflow `bugfix-sentry`.
- **pr-code-review**: GitHub `pull_request.opened` (no drafts) → the agent `code-reviewer` posts a review on the PR (+ a summary in the channel, if set).
- **daily-digest**: every day at 9:00 Europe/Warsaw → the agent `team-digest` posts the digest in the channel; `BRAK_ZMIAN` (the "no changes" marker) = sends nothing.
- **hive5-health-check**: weekdays at 9:00 Europe/Warsaw → the Guide (`hive5-guide`) checks the setup of the person who turned it on and writes to their DM with it; `NO_CHANGES` = sends nothing (D109). From 0.2.0 it needs `hive5-guide@>=0.3.0`, since the built-in Guide updates itself (D110).
