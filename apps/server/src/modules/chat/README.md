# Server module: `chat`

Czat jak Slack (PLAN §3). Kod: `index.ts` (rejestracja), `service.ts` (logika + `ChatService`),
`agent-runner.ts` (tury agentów i streaming), `actions.ts` („Utwórz zadanie z rozmowy”, „Zapisz do
wiedzy”), `routes.ts` (HTTP), `attachments.ts` + `attachment-routes.ts` (załączniki), `mentions.ts`,
`transcript.ts`, `types.ts` (rozszerzenia kontraktów).

## Model danych (`migrations/100_chat_init.sql`)
- `chat_channels` — `public | private | dm | group_dm`; DM-y są unikalne per zbiór uczestników
  (`dm_key`), nazwy kanałów unikalne w org (bez archiwalnych). `is_default` = kanał, do którego trafia
  każdy członek organizacji (`#ogólny`, tworzony leniwie przy `GET /channels`).
- `chat_channel_members` — członkowie: ludzie i agenci, `role owner|member`, `last_read_at` (nieprzeczytane).
- `chat_messages` — wątki (`thread_id` = root), `reply_count`, `mentions` jsonb (GIN), soft delete,
  `search tsvector` (`to_tsvector('hive', body)`, GIN).
- `chat_reactions` — (wiadomość, użytkownik, emoji).
- `chat_attachments` (`101_chat_attachments.sql`) — rekordy plików: kto przesłał, kanał, wiadomość,
  nazwa, typ (wykryty z zawartości), rozmiar, sha256, wymiary, `has_thumbnail`, początek treści plików
  tekstowych (`content_text`) i `search tsvector` (nazwa A + treść C). Bajty są w serwisie `files`
  (przestrzeń `chat`, adresowane sha256 — deduplikacja). `chat_messages.attachments` trzyma kopię
  `Attachment[]` (kolejność z `position`) do szybkiego renderowania.

## Załączniki
- Cykl życia: **przesłany** (`message_id IS NULL`, widzi tylko autor uploadu, GC po 24 h,
  maks. 50 niewysłanych na osobę) → **wysłany** (`POST …/messages {attachmentIds}` w tej samej
  transakcji co wiadomość; id musi być niewysłanym uploadem autora z tej samej org i dla tego
  kanału) → **usunięty** (usunięcie wiadomości: `deleted_at`, dostęp znika od razu, bajty kasowane gdy
  żaden żywy rekord nie wskazuje tego sha256; świeżo zdeduplikowane pliki (<60 s) zbiera godzinny GC).
- Uprawnienia pobierania = uprawnienia odczytu kanału (publiczny w org / członek kanału prywatnego
  i DM), sprawdzane przy każdym żądaniu — usunięcie z kanału odbiera dostęp. Brak dostępu = 404.
- Linki podpisane (`POST /attachments/:id/link` → `?exp&sig`, HMAC z kluczem pochodnym od
  `SESSION_SECRET`, domyślnie 300 s, `HIVE_ATTACHMENT_URL_TTL_S`) działają bez sesji — desktop
  otwiera nimi pliki w przeglądarce systemowej, runnery urządzeń pobierają nimi załączniki
  (`files.toRunAttachments`, 1 h). Podpis obejmuje ścieżkę konkretnego pliku; usunięcie wiadomości
  unieważnia również podpisane linki.
- Serwowanie: `X-Content-Type-Options: nosniff`, CSP `sandbox` (poza PDF), HTML/SVG/JS zawsze jako
  `application/octet-stream` + `attachment`, obrazy/PDF/tekst/wideo inline (`?download=1` wymusza
  pobranie), `ETag` = sha256, zakresy `Range` (wideo), miniatury WEBP `?thumb=1` (≤ 480 px).
- Limit rozmiaru: `HIVE_ATTACHMENT_MAX_BYTES` (domyślnie 25 MiB), maks. 10 plików w wiadomości;
  wiadomość może składać się z samych plików.
- Wyszukiwanie: `/search` znajduje wiadomości także po nazwie i treści (pliki tekstowe) załączników
  (`matchedAttachmentIds` w wyniku); `GET /attachments` to przeglądarka plików (moduł web `files`).
- Agenci: pliki tekstowe wiadomości wyzwalającej są wklejane do promptu (≤ 100 KB/plik, 256 KB
  razem); pozostałe trafiają do `agents.runAgent({ attachments })` z
  `context.inlinedAttachmentIds` — moduł agentów materializuje je przez
  `files.prepareRunInput` (obrazy jako wejście obrazowe, inne pliki w
  `<workspace>/.hive/attachments/<runId>/`). `ChatService.getAttachment/readAttachment` czytają
  rekordy/bajty dla innych modułów. Transkrypty pokazują `📎 nazwy plików`.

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
| GET/POST | `/channels/:id/messages` | `?before=&limit=` / `{body, threadId?, clientId?, attachmentIds?}` |
| GET/PATCH/DELETE | `/messages/:id` | |
| GET | `/messages/:id/thread`, `/messages/:id/transcript?thread=0|1` | |
| POST | `/messages/:id/reactions` | `{emoji}` (przełącza) |
| POST | `/messages/:id/task` | `{projectId, title?, description?, includeThread, priority?, assignee?, startWorkflowId?}` → `tasks.createTask` |
| POST | `/messages/:id/knowledge` | `{scope: org|project|user, projectId?, title?, note?, tags?, includeThread}` → `knowledge.write` |
| GET | `/task-options` | agenci + workflow (jeśli serwis workflows udostępnia listę) |
| GET | `/search?q=&channelId=` | full-text (prefiksy dla zwykłych zapytań, składnia websearch dla `"…"`, `-`, `OR`), także nazwy/treść załączników |
| GET | `/attachments/config` | `{maxBytes, perMessage}` |
| POST | `/attachments` | multipart: pole `file` (+ `channelId` jako pole przed plikiem lub `?channelId=`) → `201 {attachment}`; 413 `file_too_large`, 429 za dużo niewysłanych |
| DELETE | `/attachments/:id` | usuń własny niewysłany upload |
| GET | `/attachments?q=&kind=&channelId=&before=&limit=` | pliki z czytelnych kanałów (`kind`: image, media, document, other) (najnowsze pierwsze, kursor `before` = `postedAt`) |
| POST | `/attachments/:id/link` | `{download?, thumb?}` → `{url, expiresAt}` (podpisany, bez sesji) |
| GET | `/attachments/:id/:name` | pobranie (sesja/bearer albo podpis); `?thumb=1`, `?download=1`, `Range` |

## Znane luki
- `/task-options` listuje workflow przez `workflows.listDefinitions(orgId)`; `chat.listChannels(orgId)` służy pickerom innych modułów.
- Moduł agentów musi jeszcze użyć `files.prepareRunInput` / `files.toRunAttachments` dla
  `RunAgentOptions.attachments` (obrazy jako bloki obrazowe, pliki w workspace, `RunnerJob.attachments`).
- Agenci nie mogą jeszcze sami dołączać plików do odpowiedzi (upload jest per użytkownik).
- `files` w `HiveServices` jest deklarowany przez `modules/files/types.ts` (declaration merging) —
  do przeniesienia do `packages/contracts/src/services.ts`.
