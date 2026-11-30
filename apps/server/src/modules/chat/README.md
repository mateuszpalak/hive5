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
- **Goście w rozmowach prywatnych.** Skład DM / DM grupowego to jego tożsamość (`dm_key`), więc agent
  wspomniany w rozmowie prywatnej, której nie jest uczestnikiem, odpowiada na tę jedną wiadomość jako
  gość (`metadata.guest = true`, `invitedBy`) w tym samym miejscu (karta, wątek) i nie dołącza — 1:1
  zostaje 1:1, kolejne wiadomości trafiają tylko do agenta rozmowy. Płaci osoba, która wysłała
  wiadomość (PLQ-414), run należy do tej rozmowy (prywatny). Na stałą rozmowę we trójkę UI proponuje
  „Utwórz rozmowę grupową z @Agent” (osobny DM grupowy przez `POST /dms`). `addMembers` odrzuca DM-y.
  Migracja `107_chat_dm_mention_guests.sql` naprawiła rozmowy, do których agent dołączył wzmianką
  wcześniej: stają się DM-ami grupowymi swojego składu (historia i karty bez zmian), a klucz 1:1 jest
  zwolniony — „Napisz wiadomość” otwiera świeży 1:1.
- Odpowiedź: wiadomość-placeholder agenta (`metadata.streaming = true`) w tym samym miejscu (wątek albo
  kanał), tekst strumieniowany eventem `chat.message.streaming` (throttle 120 ms), aktywność narzędzi
  eventem `chat.agent.activity`, na końcu `chat.message.updated` z treścią i `metadata.{runId,status}`.
- Agent → agent (delegacja przez wzmiankę w odpowiedzi) do głębokości 3; agent nie wywołuje sam siebie.
- `POST /messages/:id/cancel` przerywa trwającą odpowiedź. Brak modułu agentów → wiadomość systemowa.
- **Seria wiadomości → jedna tura (idea F4).** Wiadomości osoby do agenta w jednej rozmowie (agent +
  kanał + wątek / karta DM + osoba, `turnKey`) czekają na chwilę ciszy: `HIVE_CHAT_BATCH_MS`
  (domyślnie 2000 ms, `0` = wyłączone; w testach domyślnie 0), po wiadomości zakończonej „?” tylko
  600 ms, łącznie najwyżej 4 okna od pierwszej. Potem jedna tura z wszystkimi wiadomościami w prompcie
  (`metadata.batchedIds` odpowiedzi), płaci ich nadawca. Na kanale „a jeszcze…” tej samej osoby bez
  nowej wzmianki dołącza do serii. W trakcie event `chat.agent.batching {until}` („… czeka na resztę…”,
  `until: null` czyści). Od razu (bez okna i bez sterowania) ruszają: odpowiedzi agentów (delegacja),
  odpowiedzi na karty wyboru i komendy właściciela (`!stop` …).
- **Wiadomość w trakcie tury → steer.** Kolejna wiadomość tej samej osoby w tej samej rozmowie, gdy tura
  trwa, idzie do przebiegu przez `agents.steerRun` (sesje Hive5 Core i urządzenia: `session.send
  {mode:'steer'}`); wiadomość dostaje `metadata.agentSteer {agentId, replyId, state:'steered'}`. Gdy
  przebieg tego nie umie (SDK w procesie → 409 `not_steerable`, sesja jeszcze nie wstała, wiadomość
  z załącznikami) — `state:'queued'` i agent odpowiada na nią zaraz po bieżącej turze (znacznik
  znika, `agentSteer: null`). „Zatrzymaj” porzuca kolejkę. Wiadomość innej osoby nie trafia do cudzej
  (płatnej przez kogoś innego) tury — ma własną.

## Odpowiedzi bez @wzmianki (pomysł F3, `router.ts`)

Opt-in per kanał (`chat_channels.agent_router`, domyślnie wyłączone; zmieniają właściciele kanału i
administratorzy: `PATCH /channels/:id { agentRouter: { enabled, maxPerHour, topics } }`). Gdy jest
włączone, wiadomość osoby na kanale bez żadnej wzmianki (ani osoby, ani agenta) przechodzi przez router:

1. **Kandydaci z kodu (bez modelu):** agenci-członkowie kanału, których autor może wołać
   (`canInvokeAgent`, `!off`), z sygnałami: temat agenta ustawiony w kanale, słowa z nazwy / roli /
   opisu / umiejętności (prosty rdzeń 5 liter na odmianę), niedawny udział w wątku lub rozmowie.
   Najwyżej 3. Brak sygnałów = brak kandydatów, nic nie jest wywoływane.
2. **Ocena:** jedno wywołanie `agents.quickJudge` (najtańszy model providera, bez narzędzi, 1 tura) na
   koncie autora wiadomości (PLQ-414). Brak konta lub wyczerpany limit → cichy `payer_skipped`.
3. **Wybór:** najlepszy kandydat z oceną ≥ `ROUTER_SCORE_THRESHOLD` (0,6) dostaje zwykłą turę z
   `metadata.routed {score, reason, decisionId}` (w UI „Odpowiada bez @wzmianki, bo: …”). Prompt mówi
   mu, że może spasować: odpowiedź `[PASS]` usuwa placeholder i niczego nie publikuje (nic nie jest
   pokazywane, dopóki tekst może jeszcze być `[PASS]`).

Z oknem sklejania (F4, `HIVE_CHAT_BATCH_MS`): seria niezaadresowanych wiadomości jednej osoby w jednym
miejscu to jedna decyzja routera i jedna tura (`metadata.batchedIds`); kolejne wiadomości tej osoby
w trakcie tury z routera trafiają do niej (steer / kolejka), nigdy do tury innej osoby. `[PASS]` działa
też dla tury ze sklejonych wiadomości.

Limit tur na godzinę na kanał (`maxPerHour`, domyślnie 6) liczy wpisy `invoked` / `passed` /
`agent_failed`. Każda decyzja trafia do `chat_router_decisions`; `GET /channels/:id/router-log` (tylko
zarządzający kanałem) i dziennik w ustawieniach kanału, zakładka „Bez wzmianki”.

## Karty wyboru (`choices.ts`, narzędzie agentów `ask_choices`)
- Agent kończy turę pytaniem z opcjami A–F (2–6, etykieta + opcjonalny opis), opcjonalnie „Inna odpowiedź…”
  i wielokrotnym wyborem. Karta to zwykła wiadomość agenta z `metadata.choices` (`MessageChoices` z
  `@hive/contracts`); `body` to tekstowa wersja (transkrypty, wyszukiwanie, powiadomienia). Trafia do rozmowy
  przebiegu: wątek i karta DM (PLQ-407) jak `post_message`. Przebieg spoza czatu dostaje błąd narzędzia.
- Kto odpowiada: `answerBy: requester` (domyślnie) — tylko osoba, dla której agent pracuje
  (`addressedTo` = acting user, także na kanałach); `anyone` — każdy, kto może pisać w rozmowie.
  Opcjonalnie `expiresInMinutes` (`expiresAt`), po którym karta nie przyjmuje odpowiedzi.
- `POST /messages/:id/choice` zajmuje kartę warunkowym `UPDATE` (pierwsza odpowiedź wygrywa,
  `metadata.choices.answer`), potem publikuje odpowiedź jako wiadomość osoby (`B. Postgres`,
  `metadata.choiceAnswer {messageId, agentId, keys}` — ustawia ją tylko serwer). Runner traktuje ją jak
  wiadomość do pytającego agenta (także bez wzmianki na kanale), więc kolejna tura rusza na limicie
  odpowiadającej osoby (PLQ-414 `caller`). Błąd publikacji zwalnia kartę.
- Tura, która zakończyła się samą kartą (pusty tekst), nie zostawia pustej odpowiedzi: placeholder jest
  usuwany (`discardPlaceholder`).

## Prośby o decyzję (PLQ-432, D30: `decisions.ts`, `decision-tokens.ts`, `decision-routes.ts`)
- Jedna tabela `chat_decisions` (`123_chat_decisions.sql`) dla narzędzia agentów `request_decision` i CLI
  `hive ask`. Decyzja to karta wyboru (`metadata.choices` z `decision {id, via, context?, tokenName?,
  cancelled?}` i `metadata.decisionId`), więc odpowiada się na nią tam, gdzie na każdą kartę: czat, Wyspa
  powiadomień, Skrzynka / Pulpit (`dashboard.decision`, rodzaj `choice`). Bez opcji pytanie jest typu Tak / Nie.
- Odpowiedź: `POST /messages/:id/choice` → warunkowy `UPDATE … WHERE status = 'pending' AND expires_at > now()`
  (pierwsza wygrywa, kolejne 409 z `details.answeredBy`), karta dostaje `answer`, **bez wiadomości-odpowiedzi**
  (`reply: null`) — nic nie uruchamia tury agenta (runner pomija wiadomości z `decisionId`). Event
  `chat.decision.changed` (odpowiedź, wygaśnięcie, wycofanie) budzi czekających.
- Gdzie: kanał przebiegu / `--channel` / kanał tokenu; bez kanału DM (agent ↔ osoba, dla której pracuje;
  osoba ↔ `--to`). Kto: `to` (uchwyt, e-mail, id, imię) albo każdy, kto może pisać (w DM 1:1: ta osoba).
- Karta (agenta albo decyzja) skierowana do osoby zawsze daje jej powiadomienie `approval` (dźwięk
  oczekiwania, Wyspa) niezależnie od poziomu powiadomień kanału (`waitingAddressee`), plus `inbox.changed`.
- Tokeny decyzji: `hive_dec_…`, zakres `decisions:ask`, opcjonalnie jeden kanał, HMAC w bazie, pokazywane raz,
  domyślnie 90 dni (maks. 365), maks. 50 aktywnych na osobę. Nie działają jako sesja; czytają tylko decyzje
  zadane przez właściciela tokenu.

| metoda | ścieżka | auth | opis |
|---|---|---|---|
| POST | `/decisions` | token decyzji | `{question, options?, allowFreeText?, to?, channel?, timeoutSeconds? \| expiresAt?, context?, key?}` → `201 {decision}`; ten sam `key` → ta sama decyzja |
| GET | `/decisions/:id?wait=0..25` | token decyzji | `{decision}`; z `wait` czeka (long-poll), aż przestanie być `pending` |
| GET/POST | `/decision-tokens` | sesja | lista / `{name, channelId?, expiresInDays?}` → `201 {token, info}` |
| DELETE | `/decision-tokens/:id` | sesja | unieważnienie |

CLI (`apps/server/src/cli/hive.ts`, `npm run hive -- ask …` albo bin `hive`): `HIVE_URL`, `HIVE_TOKEN`;
`hive ask "Pytanie?" --option A --option B [--to @osoba] [--channel #kanał] [--wait] [--timeout 10m] [--json]`;
kody wyjścia 0 odpowiedź (albo zadane bez `--wait`), 2 minął czas, 1 błąd / wycofane.

## Serwis `chat` (ChatService + rozszerzenia)
`postMessage` (także jako agent/system; agent spoza kanału publicznego zostaje dodany), `getThreadTranscript`,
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
| POST | `/messages/:id/task` | `{projectId, boardId?, title?, description?, includeThread, priority?, assignee?, startWorkflowId?}` → `tasks.createTask` (with `channelId`: without `boardId` the channel's default board, PLQ-459) |
| POST | `/messages/:id/knowledge` | `{scope: org|project|user, projectId?, title?, note?, tags?, includeThread}` → `knowledge.write` |
| POST | `/messages/:id/choice` | odpowiedź na kartę wyboru `{keys?, other?}` → `201 {message (karta), reply}`; 403 gdy pytanie jest do innej osoby, 409 gdy już odpowiedziano / wygasło |
| GET | `/task-options` | agenci + workflow (jeśli serwis workflows udostępnia listę) |
| GET | `/task-boards?projectId=&channelId=` | PLQ-459 (D36): `{ boards, channelBoard }` for the „Tablica” field of „Utwórz zadanie z rozmowy” |
| GET | `/search?q=&channelId=` | full-text (prefiksy dla zwykłych zapytań, składnia websearch dla `"…"`, `-`, `OR`), także nazwy/treść załączników |
| GET | `/attachments/config` | `{maxBytes, perMessage}` |
| POST | `/attachments` | multipart: pole `file` (+ `channelId` jako pole przed plikiem lub `?channelId=`) → `201 {attachment}`; 413 `file_too_large`, 429 za dużo niewysłanych |
| DELETE | `/attachments/:id` | usuń własny niewysłany upload |
| GET | `/attachments?q=&kind=&channelId=&before=&limit=` | pliki z czytelnych kanałów (`kind`: image, media, document, other) (najnowsze pierwsze, kursor `before` = `postedAt`) |
| POST | `/attachments/:id/link` | `{download?, thumb?}` → `{url, expiresAt}` (podpisany, bez sesji) |
| GET | `/attachments/:id/:name` | pobranie (sesja/bearer albo podpis); `?thumb=1`, `?download=1`, `Range` |

## v3 (PLAN §15.1 p.2, p.5, p.6)
Kod: `reminders.ts` (przypomnienia, wkład do skrzynki i pulpitu), `presets.ts` (presety w strefie
czasowej osoby), `notifications.ts` (poziomy powiadomień, obserwowanie wątków, wzmianki „auto”,
aktywność klientów), `v3-routes.ts` (HTTP). Migracje `103_chat_channel_ttl.sql`,
`104_chat_notifications.sql`, `105_chat_reminders.sql` (zakres chat 103–109).

### „Przypomnij mi później”
- `chat_reminders`: właściciel (`user_id`) — jedyna osoba, która widzi przypomnienie (inni dostają
  404), cel `message` (kanał, wiadomość, wątek) albo `note` (wymaga treści), `remind_at`,
  `time_zone`, `status pending | fired | done | cancelled`, `snooze_count`.
- Presety `20m | 1h | 3h | tomorrow | next_week` serwer liczy w strefie IANA osoby
  (`{preset, timeZone}`; „jutro 9:00” i „poniedziałek 9:00” z uwzględnieniem zmiany czasu); „własna
  data” to `{remindAt}`. Termin w przeszłości lub dalej niż 2 lata → 400; maks. 500 aktywnych.
- Zegar (`HIVE_CHAT_REMINDER_TICK_MS`, domyślnie 20 s) przełącza zaległe na `fired` (`FOR UPDATE SKIP
  LOCKED` — bezpieczne przy kilku instancjach), wysyła `reminder.fired`, `reminder.changed`,
  `inbox.changed` i powiadomienie `kind: reminder` tylko do właściciela. `fired` zostaje „do
  załatwienia”, dopóki właściciel nie odłoży (`snooze`), nie oznaczy jako zrobione ani nie usunie.
- Usunięcie wiadomości → jej przypomnienia `cancelled`. Podgląd wiadomości (`preview`) tylko, gdy
  właściciel wciąż może czytać kanał.
- Serwis dla innych modułów: `ctx.services.optional('chat')?.reminders` (`ChatRemindersService` w
  `types.ts`: `list`, `due`, `get`, `create`, `snooze`, `complete`, `remove`). Kontrybutory
  `chat.reminders` dla skrzynki (`inbox`: zaległe; w zakładce „Przypomnienia” także zaplanowane) i
  pulpitu (`counters.reminders = {due, next}`).

### Kanały tymczasowe
- `chat_channels.ttl_days` (1–365, tylko kanały publiczne/prywatne, nie domyślny),
  `last_activity_at` (wiadomość osoby lub agenta, „Przedłuż”; wiadomości systemowe się nie liczą),
  `archive_reason manual | ttl`, `template_slug`. `Channel.expiresAt` = ostatnia aktywność + TTL.
- Sprzątacz (`HIVE_CHAT_TTL_SWEEP_MS`, domyślnie 10 min) archiwizuje przeterminowane kanały
  (warunek sprawdzany w samym UPDATE), zostawia wiadomość systemową i emituje
  `chat.channel.updated` + `chat.channel.expired`. Archiwum: tylko do odczytu, nadal w wyszukiwarce;
  przywraca właściciel kanału lub admin (`PATCH {archived:false}` — licznik startuje od nowa).
  Ręczna archiwizacja i przywrócenie też zostawiają wiadomość systemową.
- „Przedłuż” (`POST /channels/:id/extend`) — każdy członek z prawem pisania; zmiana długości
  (`ttlDays`) tylko dla zarządzających.

### Ciche powiadomienia
- `chat_channel_members.notification_level all | mentions | none` (NULL = domyślny: DM „all”,
  kanały „mentions”); decyzję podejmuje `shouldNotify` z kontraktów.
- `chat_thread_subscriptions` (`following | muted | none`, `explicit`): automatycznie obserwuje
  autor odpowiedzi, autor wątku i wzmiankowani; wybór osoby (`explicit`) nigdy nie jest nadpisywany.
- „Wyślij też na kanał”: `chat_messages.also_sent_to_channel` — odpowiedź jest też na osi kanału i
  liczy się do nieprzeczytanych.
- Wzmianki „auto” (`Mention.auto`): wiadomości workflow/automatyzacji (`metadata.workflowRunId |
  automationId | automationRunId`) oznaczające `onBehalfOf` oraz `metadata.autoMentionUserIds`
  wiadomości nie-ludzi — renderowane jak wzmianka, ale nie powiadamiają i nie liczą się do wzmianek.
- Rodzaje powiadomień: `mention`, `dm`, `thread` (obserwowany wątek), `system` (kanał „wszystko”),
  `reminder`. Każde ma `activeElsewhere` i `activeClientIds` — klienci (karta, okno, telefon)
  zgłaszają aktywność `POST /activity {clientId}`; okno 2 min. Klient pokazuje natywne
  powiadomienie tylko, gdy żaden INNY klient nie był aktywny.

| metoda | ścieżka | opis |
|---|---|---|
| GET | `/reminders?status=active|due|pending|done|all` | moje przypomnienia + `summary {due, next}` |
| GET | `/reminders/summary` | `{due, next}` |
| POST | `/reminders` | `{target, note?, remindAt}` albo `{target, note?, preset, timeZone}` |
| GET/PATCH/DELETE | `/reminders/:id` | `PATCH {note?, remindAt?, status?: pending|done}` |
| POST | `/reminders/:id/snooze` | `{remindAt}` albo `{preset, timeZone?}` |
| POST | `/reminders/:id/complete` | |
| PUT | `/channels/:id/notifications` | `{level: all|mentions|none|null}` |
| GET/PUT | `/messages/:id/subscription` | `{state: following|muted|none}` (dowolna wiadomość wątku) |
| POST | `/channels/:id/extend` | `{ttlDays?}` |
| POST | `/activity` | `{clientId}` → 204 |
| POST | `/channels`, PATCH `/channels/:id` | także `ttlDays` |
| POST | `/channels/:id/messages` | także `alsoSendToChannel` (tylko odpowiedzi w wątku) |

## Karty rozmów prywatnych (PLQ-407)
Kod: `conversations.ts`, migracja `106_chat_conversations.sql`.
- DM / grupowy DM może mieć kilka osobnych rozmów („jak w czacie z asystentem”). `chat_conversations` (wspólne:
  tytuł, `title_source auto|manual`, archiwum) + `chat_conversation_members` (per osoba:
  `last_read_at`, `hidden_at` = zamknięta karta). `chat_messages.conversation_id` NULL = karta
  „Główna” — dotychczasowa historia zostaje bez migracji danych. Odpowiedzi w wątku dziedziczą kartę
  korzenia.
- Tytuł: pierwsza wiadomość osoby w karcie (`autoTitle`, heurystyka bez wywołania modelu); pusty
  tytuł przy zmianie nazwy wraca do automatycznego.
- Nieprzeczytane: `ChannelSummary.unread/mentions` = karta główna + otwarte (niezarchiwizowane)
  karty, każda z własną pozycją odczytu. `POST /channels/:id/read {conversationId?, allTabs?}`.
- Nowa wiadomość otwiera ponownie kartę zamkniętą przez kogokolwiek. Do zarchiwizowanej karty ludzie
  nie piszą (400), dopóki ktoś jej nie otworzy ponownie.
- Agenci: transkrypt tylko z karty, odpowiedź w tej samej karcie, `context.conversationId` (narzędzie
  `post_message` pisze do tej karty) i `context.conversationKey = chat:<kanał>:<karta|main>` — moduł
  agentów wznawia osobną sesję dostawcy na kartę (agent + kanał + karta + osoba). Pamięć agenta
  pozostaje wspólna.
- Linki: `?c=<id karty>` (powiadomienia, wyszukiwarka); klient otwiera właściwą kartę także dla
  starszych linków `?message=` (dopytuje o wiadomość).
- Zdarzenia: `chat.conversation.created`, `chat.conversation.updated` (zamknięcie karty — tylko do
  tej osoby).

| metoda | ścieżka | opis |
|---|---|---|
| GET | `/channels/:id/conversations` | `{main: {unread, mentions, …}, conversations: ChatConversationSummary[]}` (także zamknięte i archiwalne) |
| POST | `/channels/:id/conversations` | `{title?}` → nowa karta |
| PATCH | `/conversations/:id` | `{title?, archived?, hidden?}` |
| GET/POST | `/channels/:id/messages` | `?conversation=<id>` / `{conversationId}` |

## Znane luki
- `/task-options` listuje workflow przez `workflows.listDefinitions(orgId)`; `chat.listChannels(orgId)` służy pickerom innych modułów.
- Moduł agentów musi jeszcze użyć `files.prepareRunInput` / `files.toRunAttachments` dla
  `RunAgentOptions.attachments` (obrazy jako bloki obrazowe, pliki w workspace, `RunnerJob.attachments`).
- Agenci nie mogą jeszcze sami dołączać plików do odpowiedzi (upload jest per użytkownik).
- `ChatService.reminders` i `ChatService.createChannel` są deklarowane w `types.ts` (declaration
  merging) — do przeniesienia do `packages/contracts/src/services.ts`; pola `activeElsewhere` /
  `activeClientIds` powiadomień — do `HiveNotification`.
- `files` w `HiveServices` jest deklarowany przez `modules/files/types.ts` (declaration merging) —
  do przeniesienia do `packages/contracts/src/services.ts`.

## Agent ↔ agent chains (F12) and orphan replies (F7)

- Every agent reply carries `metadata.chainId` (the human message the chain started from) and the run context gets
  `chainId`. Before starting runs for agents mentioned by an agent reply the runner asks
  `agents.checkChain`; a refused chain waits on the brake card, and `agent.chain.continued` starts the waiting
  runs (`AgentRunner.continueChain`). `MAX_AGENT_DEPTH` (24) is only a hard ceiling behind the brake.
- Batched bursts (F4) and routed turns (F3) are human turns: they start a chain (root = the last message of the
  burst) and are never braked; only replies that call other agents are. A paused run takes no steering
  (`409 run_paused`): the person's follow-up is queued for the next turn.
- PLQ-433: while a plan-first run waits for its plan to be approved its reply carries `metadata.planWaiting`
  (from `agent.plan.changed`), shown as „Plan czeka na akceptację”.
- While a run is paused near the limit its reply carries `metadata.limitPaused` (the text streamed so far is
  stored), so the chat shows „Wstrzymano przy limicie — czeka na decyzję” instead of „Pisze odpowiedź…”.
- A run that outlives its chat turn (paused near the limit, then the server restarted) still finishes its reply:
  `agent.run.finished` → `finishOrphanReply` fills the streaming placeholder.
