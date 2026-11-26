# Server module: `chat`

Czat jak Slack (PLAN §3). Kod: `index.ts` (rejestracja), `service.ts` (logika + `ChatService`),
`agent-runner.ts` (tury agentów i streaming), `actions.ts` („Utwórz zadanie z rozmowy”, „Zapisz do
wiedzy”), `routes.ts` (HTTP), `mentions.ts`, `transcript.ts`, `types.ts` (rozszerzenia kontraktów).

## Model danych (`migrations/100_chat_init.sql`)
- `chat_channels` — `public | private | dm | group_dm`; DM-y są unikalne per zbiór uczestników
  (`dm_key`), nazwy kanałów unikalne w org (bez archiwalnych). `is_default` = kanał, do którego trafia
  każdy członek organizacji (`#ogólny`, tworzony leniwie przy `GET /channels`).
- `chat_channel_members` — członkowie: ludzie i agenci, `role owner|member`, `last_read_at` (nieprzeczytane).
- `chat_messages` — wątki (`thread_id` = root), `reply_count`, `mentions` jsonb (GIN), soft delete,
  `search tsvector` (`to_tsvector('hive', body)`, GIN).
- `chat_reactions` — (wiadomość, użytkownik, emoji).

## Wzmianki
Markup w treści: `@[Ala Kowalska](user:<uuid>)`, `@[Code Reviewer](agent:<uuid>)`. Zwykłe `@slug`
agenta lub `@<część e-maila przed @>` użytkownika są zamieniane na markup po stronie serwera.

## Agenci
- Wzmianka agenta (agent zostaje dodany do kanału) lub wiadomość w DM 1:1 z agentem → `agents.runAgent`
  w imieniu autora wiadomości (`actingUserId`), kontekst: `channelId`, `threadId`, `projectId`, transkrypt.
- Odpowiedź: wiadomość-placeholder agenta (`metadata.streaming = true`) w tym samym miejscu (wątek albo
  kanał), tekst strumieniowany eventem `chat.message.streaming` (throttle 120 ms), aktywność narzędzi
  eventem `chat.agent.activity`, na końcu `chat.message.updated` z treścią i `metadata.{runId,status}`.
- Agent → agent (delegacja przez wzmiankę w odpowiedzi) do głębokości 3; agent nie wywołuje sam siebie.
- `POST /messages/:id/cancel` przerywa trwającą odpowiedź. Brak modułu agentów → wiadomość systemowa.

## Serwis `chat` (ChatService + rozszerzenia)
`postMessage` (także jako agent/system; agent spoza kanału zostaje dodany), `getThreadTranscript`,
`getChannelUserIds`, `ensureDirectChannel`, oraz `getChannel`, `getMessage`, `addMembers`, `canRead`.
Rejestruje resolver audiencji `channel` i autoryzację tematów `channel:<id>` (podgląd kanału publicznego
bez członkostwa).

## HTTP (`/api/chat`, wszystkie wymagają roli `member` w org)
| metoda | ścieżka | opis |
|---|---|---|
| GET | `/directory` | użytkownicy org + agenci (nazwy, awatary, autouzupełnianie) |
| GET | `/channels` | moje kanały i DM-y z `unread`/`mentions` |
| GET | `/channels/browse?q=` | kanały publiczne (+ moje prywatne) |
| POST | `/channels` | `{name, kind, topic?, projectId?, members?}` |
| GET/PATCH | `/channels/:id` | szczegóły (`canManage`, `canWrite`) / `{name?, topic?, archived?, projectId?}` |
| POST | `/channels/:id/join`, `/channels/:id/leave`, `/channels/:id/read` | |
| GET/POST | `/channels/:id/members` | lista / `{members: [{kind,id}]}` |
| DELETE | `/channels/:id/members/:kind/:memberId` | |
| POST | `/dms` | `{members}` → istniejący lub nowy DM (1:1 lub grupowy) |
| GET/POST | `/channels/:id/messages` | `?before=&limit=` / `{body, threadId?, clientId?}` |
| GET/PATCH/DELETE | `/messages/:id` | |
| GET | `/messages/:id/thread`, `/messages/:id/transcript?thread=0|1` | |
| POST | `/messages/:id/reactions` | `{emoji}` (przełącza) |
| POST | `/messages/:id/task` | `{projectId, title?, description?, includeThread, priority?, assignee?, startWorkflowId?}` → `tasks.createTask` |
| POST | `/messages/:id/knowledge` | `{scope: org|project|user, projectId?, title?, note?, tags?, includeThread}` → `knowledge.write` |
| GET | `/task-options` | agenci + workflow (jeśli serwis workflows udostępnia listę) |
| GET | `/search?q=&channelId=` | full-text (prefiksy dla zwykłych zapytań, składnia websearch dla `"…"`, `-`, `OR`) |

## Znane luki
- `WorkflowsService` nie ma metody listującej definicje — `/task-options` używa `listDefinitions`/`listWorkflows`/`list`, jeśli moduł workflows ją doda.
- Załączniki (`attachments`) są w modelu, ale upload plików to kolejna iteracja.
