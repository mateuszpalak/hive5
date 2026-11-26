# catalog/automations — format `automation.json`

Automatyzacja = wyzwalacz + lista akcji (PLAN §9). Odwołania do agentów i workflow są **slugami**
(katalog jest wspólny dla organizacji); identyfikatory projektów i kanałów podaje użytkownik przy
włączaniu automatyzacji (`settings`).

```jsonc
{
  "schemaVersion": 1,
  "trigger": { "kind": "webhook", "source": "sentry", "event": "issue.created", "filter": { "issue.level": ["error", "fatal"] } },
  "settings": [
    { "key": "projectId", "label": "Projekt", "type": "project", "required": true }
  ],
  "actions": [
    { "id": "task", "kind": "create_task", "projectId": "{{settings.projectId}}", "title": "Błąd: {{trigger.payload.issue.title}}", "dedupeKey": "sentry:{{trigger.payload.issue.id}}" },
    { "kind": "run_workflow", "workflowSlug": "bugfix-sentry", "context": { "taskId": "{{actions.task.task.id}}" } }
  ]
}
```

Walidacja: `automationFileSchema` w `apps/server/src/modules/marketplace/formats.ts`.

## Wyzwalacze (`trigger.kind`)

| kind | pola | przykład |
|---|---|---|
| `schedule` | `cron` (składnia croner, 5 pól), `timezone` (domyślnie `Europe/Warsaw`) | `"0 9 * * *"` — codziennie 9:00; `"0 9 * * 1-5"` — dni robocze |
| `webhook` | `source` (slug aplikacji), `event` (np. `pull_request.opened`, `issue.created`), `filter?` | zdarzenia z `POST /api/plugins/<app>/webhook?org=<orgId>` (alias `POST /webhooks/<app>/<orgId>`) |
| `event` | `event` (wewnętrzny, np. `task.created`, `chat.message.created`), `filter?` | eventy z `HiveEventMap` |

`filter`: obiekt `ścieżka w payloadzie → wartość` (równość) albo `→ [wartości]` (dowolna z listy);
wszystkie warunki muszą być spełnione. Payload webhooka to znormalizowany payload pluginu
(np. GitHub: `{ repo, pr: { number, title, url, author, draft, … }, projectId? }`,
Sentry: `{ issue: { id, shortId, title, url, level, culprit, count, userCount, firstSeen, … }, projectId? }`).

## Akcje (`actions[].kind`)

| kind | pola |
|---|---|
| `run_agent` | `agentSlug`, `instruction`, `replyTo?: { channelId }` (gdzie opublikować odpowiedź; puste = nigdzie), `noChangesMarker?` (odpowiedź zaczynająca się od niego = „brak zmian”, nic nie jest publikowane) |
| `run_workflow` | `workflowSlug`, `context?` (m.in. `taskId`, `projectId`, `inputs`) |
| `create_task` | `projectId`, `title`, `description?`, `priority?`, `labels?`, `assignee?: { kind: user\|agent, slugOrId }`, `dedupeKey?` (otwarte zadanie z tym kluczem jest użyte ponownie zamiast tworzenia duplikatu) |
| `post_message` | `channelId`, `body` |

Każda akcja może mieć `id`; jej wynik jest dostępny w kolejnych akcjach jako `{{actions.<id>.…}}`
(`create_task` → `actions.<id>.task`, `run_agent` → `actions.<id>.result`, `run_workflow` → `actions.<id>.run`).

## Zmienne

`{{trigger.payload.*}}`, `{{trigger.event}}`, `{{settings.<key>}}`, `{{actions.<id>.*}}`, `{{now}}` (ISO).
Każde `{{settings.x}}` musi być zadeklarowane w `settings` (sprawdza walidator).

## `settings`

`{ key, label, type: project | channel | string | number | boolean, required?, help?, default? }` —
formularz pokazywany przy włączaniu automatyzacji.

## Automatyzacje w katalogu

- **sentry-bugfix** — Sentry `issue.created` → zadanie „Weryfikacja przyczyny i poprawka: …” (dedupe po id problemu) → workflow `bugfix-sentry`.
- **pr-code-review** — GitHub `pull_request.opened` (bez draftów) → agent `code-reviewer` publikuje review w PR (+ podsumowanie na kanale, jeśli ustawiony).
- **daily-digest** — codziennie 9:00 Europe/Warsaw → agent `team-digest` publikuje digest na kanale; `BRAK_ZMIAN` = nic nie wysyła.
