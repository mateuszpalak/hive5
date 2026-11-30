# Hive5 — plan i specyfikacja (v1)

Hive5 to wieloosobowa aplikacja webowa dla zespołu ludzi i agentów AI. Pokrywa cały proces wytwórczy:
discovery → wymagania produktowe → planowanie → implementacja → code review → testy → deploy → monitoring → automatyczna obsługa błędów.

Inspiracje (tylko pomysły/wzorce — **nie kopiujemy kodu a noncommercial project**, licencja PolyForm Noncommercial; herdr jest Apache-2.0):
- `~/refs/a noncommercial project` — logowanie do Claude przez CLI (`claude auth login --claudeai`, osobny `CLAUDE_CONFIG_DIR` na konto), odczyt limitów (Agent SDK `usage_EXPERIMENTAL...` → `rate_limits.five_hour/seven_day...` + `rate_limit_event`), manifesty pluginów, skille (Agent Skills `SKILL.md`), kanały z liderem i delegacją, pamięć z FTS5, rutyny, workflow-graf z węzłami approval. Dokumenty: `~/refs/a noncommercial project/docs/architecture/*.md`, `docs/plugin-distribution.md`.
- `~/refs/herdr-core` — runtime trwałych terminali dla agentów (JSON-RPC po unix sockecie, `schema/hc.openrpc.json`), statusy working/blocked/done. Tylko inspiracja dla własnego Hive5 Core (§4b) — bez integracji.
- `~/refs/herdr-app` — wzorce UI: sidebar agentów ze statusem (Working / Blocked = potrzebuje Ciebie / Done / Idle), „peek", oznaczanie „seen".

## 1. Stos technologiczny

| Warstwa | Wybór | Dlaczego |
|---|---|---|
| Architektura | **centralny serwer** (Docker na minipc) + **klient desktop Tauri 2** (macOS/Windows/Linux; w przyszłości iOS/Android z tego samego kodu UI) | wspólny czat zespołu wymaga serwera; Tauri 2 = jeden kod UI na desktop i mobile |
| Runtime | Node 26 (mise), TypeScript, npm workspaces | już na minipc; Node 26 uruchamia TS natywnie (type stripping) |
| Backend | Fastify 5 + `@fastify/websocket`, zod | szybki, prosty, WS do realtime |
| DB | **PostgreSQL 17** (Docker) + `postgres` (porsager) + własne migracje SQL per moduł; full-text `tsvector` (konfiguracja `simple` + unaccent, treści PL/EN); `pgvector` przygotowany pod wyszukiwanie semantyczne | wielu użytkowników naraz, LISTEN/NOTIFY, skalowanie |
| Klient | React 19 + Vite + Tailwind 4, TanStack Router + Query, opakowany w **Tauri 2** (`apps/desktop`, Rust). UI w `apps/web` musi działać też w przeglądarce (dev, testy e2e) i w widoku mobilnym (responsywny layout) | |
| Logowanie w desktopie | przycisk „Zaloguj przez Google" otwiera systemową przeglądarkę → serwer robi OAuth → przekierowanie na deep link `hive5://auth?code=…` (plugin `tauri-plugin-deep-link`) albo fallback loopback `http://127.0.0.1:<port>` → klient wymienia jednorazowy kod na token sesji (Bearer, przechowywany w `tauri-plugin-store`/keyring). Pierwsze uruchomienie pyta o adres serwera (domyślnie `https://minipc.example.ts.net:10000`) | Google nie pozwala na OAuth w webview |
| Natywne funkcje | powiadomienia systemowe (`tauri-plugin-notification`) przy wzmiankach, DM i bramkach akceptacji, badge nieprzeczytanych, tray, autostart opcjonalnie, auto-update aplikacji (`tauri-plugin-updater`) | |
| Diagramy | `@xyflow/react` (React Flow) | edytor i podgląd live workflow |
| Kanban | `@dnd-kit` | |
| Edytor wiedzy | markdown (textarea + podgląd `react-markdown`) | |
| Agenci | `@anthropic-ai/claude-agent-sdk` + CLI `claude` | jak w a noncommercial project; logowanie subskrypcją użytkownika |
| Protokół wiedzy dla agentów | MCP (`@modelcontextprotocol/sdk`) — serwer „hive" | każdy agent (również zewnętrzny, np. Claude Code w terminalu) czyta/zapisuje wiedzę |
| Auth | Google OAuth 2.0 / OpenID (własna implementacja na fetch), sesje w cookie httpOnly | |

Struktura repo:
```
apps/server        # Fastify, moduły domenowe, silnik workflow/automatyzacji, runtime pluginów (Dockerfile)
apps/web           # React UI (działa w przeglądarce i wewnątrz Tauri)
apps/desktop       # Tauri 2 (src-tauri/), ładuje zbudowane apps/web; konfiguracja pod przyszłe iOS/Android
docker-compose.yml # postgres (pgvector/pgvector:pg17) + hive-server
packages/contracts # wspólne typy/zod (API, eventy WS, manifest pluginu)
packages/plugin-sdk# interfejsy dla pluginów (provider, integration)
plugins/<slug>/    # pluginy wbudowane: claude, github, linear, sentry (każdy z manifest.json + semver)
catalog/           # zawartość marketplace: agents/, skills/, workflows/, automations/, guidelines/
data/              # (gitignored, w dev; w Docker wolumen) konfiguracje CLAUDE_CONFIG_DIR użytkowników, workspace'y
```

Moduły backendu są **auto-rejestrowane**: `apps/server/src/modules/<name>/index.ts` eksportuje `register(ctx)`; migracje w `modules/<name>/migrations/NNN_*.sql`. Frontend: `apps/web/src/modules/<name>/` eksportuje trasy i pozycje nawigacji przez `import.meta.glob`. Dzięki temu moduły rozwijane są niezależnie.

Kontekst `ctx` udostępnia: `db`, `bus` (eventy wewnętrzne + broadcast WS do uprawnionych użytkowników), `services` (rejestr serwisów między modułami, typowany w `packages/contracts`), `auth` (guardy), `config`, `plugins`.

## 2. Tożsamość, organizacje, projekty
- Logowanie Google (scopes `openid email profile`). Lista dozwolonych: `HIVE_ALLOWED_EMAILS` / `HIVE_ALLOWED_DOMAINS`. Pierwszy zalogowany = właściciel organizacji.
- `ALLOW_DEV_LOGIN=1` — logowanie testowe e-mailem bez Google (tylko dev/testy).
- Wiele osób zalogowanych jednocześnie, obecność (online/away) przez WS.
- Organizacja → wiele **projektów** (repo GitHub, projekt Linear, projekt Sentry, zasady projektu). Role: owner / admin / member.

## 3. Czat (jak Slack)
- Kanały publiczne i prywatne (członkowie), wiadomości prywatne (DM 1:1 i grupowe), wątki (reply), reakcje, @wzmianki osób i agentów, edycja/usuwanie, nieprzeczytane, wyszukiwanie (full-text Postgres), realtime przez WS, wskaźnik pisania.
- Agenci są członkami kanałów i DM. Wzmianka `@agent` lub DM do agenta uruchamia jego turę; odpowiedź streamowana do czatu.
- Akcja na wiadomości/wątku: **„Utwórz zadanie z rozmowy"** — zadanie dostaje transkrypt (wiadomość lub cały wątek) jako kontekst; opcjonalnie od razu przypisane do agenta/workflow. Akcja **„Zapisz do wiedzy"**.

## 4. Agenci
- Definicja agenta: nazwa, avatar, rola/opis, cechy (persona), instrukcje systemowe, model, przypisane skille, przypisane aplikacje (integracje/MCP), uprawnienia (read-only / ask-first / full), zasięg wiedzy (org/projekt), autor, wersja, źródło (marketplace lub własny).
- Status agenta (wzorzec herdr): `working` / `blocked` (czeka na człowieka) / `done` / `idle` — sidebar agentów.
- Uruchomienie: Claude Agent SDK z `CLAUDE_CONFIG_DIR` **użytkownika, w imieniu którego działa agent** (osoba wywołująca lub właściciel automatyzacji). Narzędzia hive dostarczone jako in-process MCP: `search_knowledge`, `write_knowledge`, `remember`, `recall`, `create_task`, `update_task`, `post_message`, `request_approval`, plus narzędzia z zainstalowanych aplikacji (github/linear/sentry). Skille materializowane do `.claude/skills/<name>/SKILL.md` w workspace agenta. Zasady (guidelines) org + projektu wstrzykiwane do instrukcji.
- Zadania programistyczne: workspace = git worktree repo projektu w `data/workspaces/<task>`.

## 4a. Runnery — gdzie wykonuje się agent (serwer albo urządzenie użytkownika)
- Abstrakcja **Runner**: każde uruchomienie agenta (tura czatu, krok workflow, automatyzacja) ma `runnerTarget`: `server` | `device:<deviceId>` | `my-device` (dowolne online urządzenie osoby wywołującej). Domyślne ustawienie per agent, nadpisywane per krok workflow / rozmowa.
- **Runner serwerowy**: proces w kontenerze serwera (działa po zamknięciu laptopa).
- **Runner lokalny** (w aplikacji desktop Tauri, jako sidecar Node/Bun): rejestruje urządzenie (nazwa, OS, właściciel, token urządzenia), utrzymuje WS do serwera (`/ws/runner`), odbiera zlecenia `run.start/steer/interrupt`, wykonuje je lokalnym Claude Code (Agent SDK, lokalne logowanie i limity użytkownika) na lokalnych repozytoriach (mapowanie projekt → lokalna ścieżka w ustawieniach urządzenia), streamuje eventy z powrotem w TYM SAMYM formacie co runner serwerowy. Narzędzia hive (wiedza, zadania, czat) dostępne lokalnie przez zdalny MCP serwera `/mcp` z tokenem.
- Uprawnienia: na urządzeniu może uruchamiać jego właściciel; może udostępnić je wybranym osobom/agentom. Lista urządzeń i status online w Ustawieniach.
- Gdy urządzenie jest offline: run w stanie `waiting_for_runner`; można wznowić po powrocie lub przenieść na serwer.
- v1 (bieżący przebieg): kontrakt runnera + runner serwerowy + rejestr urządzeń i protokół `/ws/runner`; runner lokalny w desktopie — następny przebieg.

## 4b. Hive5 Core — własny runtime agentów (zamiast herdr-core)
- Daemon w Rust (`crates/hive5-core`, binarka `hive5-core`), wzorowany na pomysłach herdr-core (Apache-2.0): trwałe sesje, które przeżywają rozłączenie klienta i restart aplikacji; JSON-RPC 2.0 po unix sockecie (Windows: named pipe) + `hive5-core connect` (stdio), schemat OpenRPC w repo; strumień eventów z `seq` i odtwarzaniem po reconnect.
- Rodzaje sesji: `agent` (Claude Code CLI w trybie stream-json, transkrypt zapisywany, wznawianie przez `--resume`, steer/interrupt, statusy working/blocked/done/idle/error wyliczane ze strumienia) oraz `terminal` (PTY, ekran jako tekst, attach/observe na żywo, przejęcie przez człowieka).
- Prośby o zgodę narzędzi (tryb ask-first) zgłaszane jako `blocked` z treścią prośby; klient (serwer Hive5 / desktop) odpowiada allow/deny.
- Tryb runnera: `hive5-core runner` łączy się z serwerem Hive5 (`/ws/runner`, token urządzenia), wykonuje `run.start/steer/interrupt` jako sesje i streamuje eventy w formacie serwera. Narzędzia Hive5 (wiedza, zadania, czat) przez zdalny MCP `/mcp`.
- Desktop: `hive5-core` dołączony jako sidecar Tauri (budowany per platforma w CI), uruchamiany z aplikacją; parowanie urządzenia z kontem jednym kliknięciem; mapowanie projekt → lokalna ścieżka repo; używa lokalnego logowania Claude Code użytkownika i jego limitów.
- Serwer: runner serwerowy też korzysta z Hive5 Core (sesje przeżywają restart serwera Hive5), z izolacją każdej sesji (osobny użytkownik systemowy / namespace, czyste środowisko bez sekretów serwera).

## 5. Konto użytkownika: Claude/Codex jako plugin providera
- Ustawienia → „Konta AI": połącz Claude (flow jak w a noncommercial project: `claude auth login --claudeai` z przechwyceniem URL przez `BROWSER`, użytkownik wkleja kod; osobny `data/users/<id>/claude`), wyloguj, status, **limity** (okno 5h, 7 dni, opus/sonnet: % użycia + reset), cache odczytu 4 min + backoff.
- Provider to plugin (`plugins/claude`) z własną wersją — aktualizowany niezależnie od aplikacji. Codex: plugin `plugins/codex` (PLQ-427, D29) — `codex app-server`, logowanie kontem ChatGPT kodem urządzenia, w Hive5 Core sesje `agent.provider = "codex"`.

## 5a. Wspólne limity w zespole i przekazywanie pracy
- Każdy użytkownik może w ustawieniach **zezwolić na pokazywanie swoich limitów Claude** zespołowi (domyślnie wyłączone; poziomy: nikt / wybrane osoby / cała organizacja). Widok „Limity zespołu": per osoba okna 5h / 7 dni (% użycia, reset), status urządzeń (online/offline), czy przyjmuje zlecenia.
- **Przekazanie wykonania**: przy zadaniu, rozmowie z agentem, kroku workflow lub przebiegu, który nie ruszył przez wyczerpany limit, akcja „Zleć wykonanie…" → wybór osoby z wolnym limitem (sortowanie po dostępnym limicie, sugestia najlepszego kandydata). Osoba dostaje prośbę (powiadomienie w aplikacji/desktopie, DM) z kontekstem i szacowanym zakresem; **akceptuje / odrzuca** (opcjonalnie: wybiera urządzenie lub serwer, limit maks. tur/czasu).
- Po akceptacji praca wykonuje się **na koncie Claude i (opcjonalnie) urządzeniu tej osoby** — przebieg ma `executorUserId` ≠ `requesterUserId`; wyniki, transkrypt i artefakty trafiają do zlecającego i zespołu jak zwykle. Wykonawca widzi, co dzieje się na jego koncie, może przerwać w każdej chwili.
- Uprawnienia: wykonawca nie dostaje dostępu do prywatnych danych zlecającego poza przekazanym kontekstem; agent działa z zakresem wiedzy zlecającego + projektu, ale narzędzia/integracje wymagają zgody wykonawcy. Audyt kto, komu, kiedy, ile zużyto.
- Opcja „Automatycznie przyjmuj zlecenia od…" (wybrane osoby, do progu limitu, np. gdy mam >50% wolnego okna 5h). Automatyczny fallback: przy wyczerpaniu limitu system sam proponuje przekazanie.
- **Współpraca w zespole — „wspólny agent, płaci wywołujący”** (PLQ-414):
  - Jeden agent = jedna tożsamość, rola i ustawienia dla całego zespołu (bez kopii per osoba).
  - **Pamięć agenta**: wpisy zapisane od tej zmiany są **wspólne dla zespołu** — czyta je i uzupełnia każdy, kto sam wywołał agenta (czat, zadanie, ręczne uruchomienie, własny workflow). Wpisy sprzed zmiany (pisane w przebiegach właściciela) **zostają prywatne dla właściciela agenta** (migracja oznacza je jako `owner`); właściciel może wybrane udostępnić — „Udostępnij zespołowi” w karcie „Pamięć agenta” na stronie agenta. Przebiegi innych osób widzą tylko wpisy wspólne (+ własną pamięć osobistą); przebiegi właściciela — wszystko. Prywatna wiedza agenta (zakres `agent` w Wiedzy) zostaje tylko dla przebiegów właściciela. Webhooki, zdarzenia i cudze automatyzacje nie dostają pamięci agenta (§15.1 p.3b).
  - **DM**: każda osoba ma z agentem własną, prywatną rozmowę (osobny kanał DM) i płaci swoim limitem Claude. Treść przebiegów z DM (polecenie, transkrypt, wyniki narzędzi) widzą tylko uczestnicy rozmowy — **administratorzy też nie**; administratorzy widzą tylko zużycie i koszt (per przebieg i per osoba). Przebiegi z kanałów administratorzy widzą jak dotąd.
  - **Kanał / wątek**: płaci osoba, która wywołała agenta — autor @wzmianki albo odpowiedzi w wątku (w łańcuchu agent → agent: człowiek na początku łańcucha). Każdy w kanale płaci za swoje wywołania.
  - **Bez cichego fallbacku**: gdy płacący nie ma połączonego konta albo ma wyczerpany limit, agent nie odpala się na cudzym koncie. Limit sprawdzany jest przed startem z ostatniego odczytu limitów — na serwerze (Agent SDK, Hive5 Core) i **na własnym urządzeniu** (runner) — oraz po błędzie CLI. W czacie odpowiedź mówi, co się stało, a wywołujący dostaje „Zleć wykonanie…”; po akceptacji odpowiedź wykonawcy trafia do tej samej rozmowy/wątku z dopiskiem „na limicie: <wykonawca>”.
  - **Workflow**: uruchomiony ręcznie — płaci osoba, która go uruchomiła; uruchomiony **zdarzeniem, harmonogramem albo webhookiem** (także przez automatyzację) — płaci **autor workflow**, nigdy właściciel organizacji. Taki start nie daje uprawnień właściciela, gdy autor nie jest tym, kto ustawił wyzwalacz. Gdy autor nie ma konta albo limitu, krok agenta **czeka** (status „czeka”) z ofertą „Zleć wykonanie…”; po akceptacji krok rusza na koncie wykonawcy. Autor spoza organizacji → krok kończy się błędem (bez przejścia na kogokolwiek innego). Workflow uruchomiony przez agenta płaci człowiek za agentem, inaczej autor.
  - **Automatyzacje**: akcja agenta — właściciel automatyzacji; przekazany krok / zlecenie — wykonawca.
  - **Widoczność**: przy odpowiedzi agenta w czacie „na limicie: <osoba>”, na stronie przebiegu „Na limicie: …”, w historii przebiegów agenta i w zużyciu (per przebieg i „Na czyim limicie” — per osoba; widzi właściciel agenta i administratorzy, każdy — swoje zużycie). Reguła wyboru płatnika jest w jednym miejscu (`resolveRunPayer`, `packages/contracts/src/payer.ts`) i nie zależy od struktury rozmów (zakładki DM, wątki).

## 6. Marketplace i pluginy
- Typy elementów: **agent, skill, app (integracja), workflow, automation, guideline (zasady), provider**.
- Każdy element ma manifest `{ kind, slug, name, version (semver), description, author, icon, category, dependencies: {skills, apps}, ... }` i jest instalowany/odinstalowywany/aktualizowany **niezależnie** (tabela `installations` per org z wersją; „Dostępna aktualizacja" gdy katalog ma wyższą wersję; changelog). Wersje niemutowalne, hash SHA-256 zawartości.
- Pluginy kodowe (provider/app) ładowane dynamicznie z `plugins/<slug>/<version>`, bez restartu aplikacji.
- Użytkownicy tworzą własne: skille (edytor SKILL.md), agentów (formularz: rola, cechy, skille, aplikacje), workflow (edytor diagramu), automatyzacje, zasady — mogą je opublikować do marketplace organizacji.
- Katalog startowy (min.): agenci *Code Reviewer* (skille: review-checklist, security-review; app: GitHub — pobiera diff PR, publikuje komentarz), *Product Discovery*, *Tech Planner*, *Implementer*, *QA/Tester*, *Bug Triager*; skille do każdego; zasady: TypeScript, Python, Go, Ruby, Rust, Git/PR; workflow: *Feature delivery* (wymagania → [bramka] → plan → [bramka] → implementacja → review → testy → [bramka] → deploy), *Bugfix z Sentry*, *Code review PR*; automatyzacje: „Nowy błąd w Sentry → zadanie + workflow bugfix", „Nowy PR → Code Reviewer", „Codzienny digest o 9:00".

## 7. Zadania i kanban
- Tablica kanban per projekt (Backlog / Todo / In progress / In review / Done; konfigurowalne kolumny), drag&drop, przypisanie do osoby lub agenta, etykiety, priorytet, linki do rozmów, artefaktów, przebiegów workflow.
- Integracja Linear: po instalacji aplikacji zadania z Linear pojawiają się na tablicy (sync dwukierunkowy statusu, webhook + okresowy pull), oznaczone źródłem.
- Zadanie z rozmowy (§3) zachowuje kontekst.

## 8. Workflow z bramkami akceptacji
- Graf węzłów: `agent` (agent + instrukcja z `{{zmiennymi}}`), `approval` (bramka: kto zatwierdza, kryteria akceptacji, wymagane artefakty), `condition`, `action` (akcja integracji, np. github.comment, linear.update), `human_task`, `start`/`end`. Krawędzie z warunkami. Wersjonowanie definicji.
- Uruchomienie z kontekstem (zadanie, rozmowa, artefakty). Silnik trwały (stan kroków w DB, wznawialny po restarcie).
- **Live diagram** (React Flow): kolor/stan każdego węzła (pending/running/blocked/succeeded/failed/skipped), log i output kroku, przycisk Zatwierdź/Odrzuć (z komentarzem) na bramce, powiadomienie w czacie i w UI do zatwierdzających.

## 9. Automatyzacje / rutyny
- Wyzwalacz: harmonogram (cron/daily/weekdays/interval), webhook integracji (github.pull_request, sentry.issue, linear.issue), event wewnętrzny (task.created, message z frazą).
- Akcja: uruchom agenta z instrukcją, uruchom workflow, utwórz zadanie, wyślij wiadomość. Historia przebiegów. „Brak zmian" nie spamuje.
- Pętla monitoringu: Sentry webhook → zadanie „Weryfikacja przyczyny i poprawka" → workflow bugfix.

## 10. Wiedza — „second brain" organizacji
- Zakresy: **organizacja**, **projekt**, **prywatne użytkownika** (pamięć osobista), **pamięć agenta**.
- Typy dokumentów: notatka, wymaganie produktowe (PRD), decyzja techniczna (ADR), kryteria akceptacji, zasady (guidelines), artefakt workflow; tagi, linki między dokumentami, historia wersji, autor (człowiek/agent).
- Wyszukiwanie full-text Postgres; widoczne dla wszystkich ludzi i agentów wg zakresu; zmiany rozgłaszane realtime.
- Serwer MCP `hive` pod `/mcp` (streamable HTTP, token per użytkownik) — wymiana wiedzy z dowolnym agentem zgodnym z MCP. (A2A — kolejna iteracja.)
- Pamięć: `remember`/`recall` per użytkownik i per agent; ustalenia użytkownika wstrzykiwane do kontekstu agentów działających w jego imieniu.
- Kod (v3): repozytoria projektu mogą być indeksowane (administrator włącza osobno każde repozytorium w **Wiedza → Kod**; nowe główne repozytorium projektu jest indeksowane domyślnie, D36): płytka kopia gałęzi na serwerze, fragmenty na granicach deklaracji, pełnotekst + wektory, przyrostowo po SHA blobów (harmonogram, scalenie PR, ręcznie); narzędzia `search_code`/`read_code` dla agentów i MCP. Czat i lokalne kopie na urządzeniach nie są indeksowane w Wiedzy.

## 11. Integracje v1
- **Claude** (provider plugin), **GitHub** (token PAT/App per org; pobranie PR i diffu, komentarz/review, webhooki PR), **Linear** (API key; sync zadań, webhook), **Sentry** (auth token + webhook issue → automatyzacja). Kolejne integracje = nowe pluginy app.
- Bez integracji z herdr-core — zamiast tego własny **Hive5 Core** (§4b).

## 12. Wdrożenie
- `docker compose` (projekt `hive`): `hive-postgres` (wolumen, bez wystawionego portu na host lub tylko 127.0.0.1:5442) + `hive-server` (127.0.0.1:3560, wolumen `hive-data` na dane pluginów/CLAUDE_CONFIG_DIR/workspace'y; obraz zawiera `claude` CLI i git). Na minipc dostęp do dockera przez `sg docker -c '…'` (sesja nie ma jeszcze grupy). Nie ruszać istniejących kontenerów `gator-*`.
- `tailscale serve --bg --https=10000 http://127.0.0.1:3560` → `https://minipc.example.ts.net:10000`.
- Desktop: `npm run desktop:dev`, `npm run desktop:build` → paczki (.deb/.AppImage na Linux; na macOS budowane na Macu użytkownika, instrukcja w README). Budowa Tauri na Linux wymaga `libwebkit2gtk-4.1-dev` itd. (instaluje użytkownik przez sudo).
- Google OAuth redirect: `https://minipc.example.ts.net:10000/auth/google/callback`.
- `.env`: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `HIVE_BASE_URL`, `HIVE_ALLOWED_EMAILS`, `SESSION_SECRET`, `HIVE_DATA_DIR`.

## 13. Jakość
- Testy: vitest (unit dla silnika workflow, uprawnień, pluginów, auth), test e2e smoke (dev-login → kanał → wiadomość → zadanie z rozmowy → workflow z bramką).
- `npm run build`, `npm run typecheck`, `npm test` muszą przechodzić.

## 14. Dashboard — „co teraz ważne"
- Strona startowa aplikacji (pierwsza pozycja nawigacji, także na mobile). Personalizowany pod zalogowaną osobę, aktualizowany na żywo (WS).
- **Wymaga Twojej decyzji**: bramki akceptacji czekające na mnie, prośby o zgodę narzędzi od agentów (blocked), prośby o przekazanie wykonania (§5a), zadania human_task, wzmianki/DM bez odpowiedzi — z akcjami wprost z dashboardu (Zatwierdź/Odrzuć/Otwórz).
- **Liczniki i stan**: otwarte błędy do naprawy (Sentry, z trendem), zadania per status (moje / zespołu), PR-y czekające na review, przebiegi workflow w toku / zablokowane / nieudane, agenci pracujący teraz, automatyzacje z błędami, urządzenia online.
- **Moje limity Claude** + skrót „Limity zespołu" (jeśli udostępnione).
- **Ostatnia aktywność**: oś zdarzeń (deploye, zakończone przebiegi, nowe artefakty/decyzje w wiedzy).
- Widżety konfigurowalne (włącz/wyłącz, kolejność), filtr projektu; każdy element klikalny do szczegółów.

## 15. v3: pomysły z an Apache-2.0 project (an Apache-2.0 project, Apache-2.0)
Analiza z 2026-11-26. an Apache-2.0 project to self-hosted workspace ludzi i agentów (relay Nostr, Tauri, Flutter). Bierzemy pomysły, a kod tylko z zachowaniem licencji Apache-2.0 (NOTICE i atrybucja w pliku). Nie bierzemy: Nostr i kluczy kryptograficznych, własnego hostingu git, moderacji społeczności, mesh GPU.

### 15.1 Do zbudowania teraz (v3)
Stan na 2026-11-26: punkty 1–13 są zbudowane i przetestowane (testy jednostkowe i e2e smoke na instancji testowej) ✅. Wdrożenie: `sg docker -c 'docker compose -p hive up -d --build'` (migracje przy starcie). Szczegóły i znane ograniczenia: README → „Nowości v3”.

1. ✅ **⌘K i skróty**: szybki przełącznik (kanały, DM, agenci, zadania, workflow, dokumenty wiedzy, strony), ⇧⌘K nowa wiadomość, Alt+↑/↓ poprzedni/następny nieprzeczytany kanał, Esc oznacz jako przeczytane, ⌘/ lista skrótów.
2. ✅ **„Przypomnij mi później”**: na wiadomości (20 min, 1 h, 3 h, jutro 9:00, przyszły tydzień, własna data) i jako zwykła notatka. Panel przypomnień, odkładanie, powiadomienie o czasie. Przypomnienia trafiają do skrzynki i na pulpit. Widzi je tylko właściciel.
3. ✅ **Bezpieczniki agentów**:
   - (a) Agent nigdy nie wypełnia wymaganej akceptacji człowieka na bramce. Akceptacja od agenta liczy się jak akceptacja jego właściciela i nie spełnia wymogu niezależnego review pracy tego właściciela.
   - (b) Każde uruchomienie (agenta, workflow, automatyzacji) zapisuje swoją przyczynę: osoba, harmonogram, webhook, zdarzenie, inny agent. Uruchomienia z webhooka lub od osoby trzeciej nie działają z uprawnieniami właściciela.
   - (c) Ustawienie agenta „kto może mnie wołać”: właściciel / lista osób / wszyscy członkowie kanału / nikt.
   - (d) Komendy właściciela w czacie: `!stop` (przerwij bieżący przebieg), `!reset` (nowa sesja), `!off` (wyłącz agenta).
4. ✅ **Hooki pilnujące agenta** (Claude Agent SDK hooks):
   - Stop z niedokończonymi TODO zwraca agenta do pracy (maks. 3 razy na prompt).
   - „Reply guard”: tura nie kończy się bez odpowiedzi w czacie.
   - Po kompaktowaniu kontekstu ponownie wstrzykujemy stan (zadanie, kryteria, TODO).
5. ✅ **Kanały tymczasowe**: TTL bezczynności (domyślnie 7 dni) dla kanałów incydentu, PR-a lub zadania. Po TTL kanał jest automatycznie archiwizowany (tylko do odczytu, zostaje w wyszukiwarce). Licznik w nagłówku kanału, „przedłuż” jednym kliknięciem.
6. ✅ **Ciche powiadomienia domyślnie**: powiadamiamy o wzmiankach, DM, odpowiedziach w obserwowanych wątkach i kanałach ustawionych na „wszystko”.
   - Wyciszanie kanału i wątku, obserwowanie wątku.
   - „Wyślij też na kanał” przy odpowiedzi w wątku.
   - Automatyczne wzmianki workflow o właścicielu nie są wzmiankami.
   - Natywne powiadomienia są wstrzymane, gdy użytkownik jest aktywny w aplikacji na innym urządzeniu.
7. ✅ **Funkcje w podglądzie**: `preview-features.json` (id, nazwa, opis, platformy, domyślnie). Przełączniki w Ustawienia → Eksperymentalne, flagi po stronie serwera per organizacja.
8. ✅ **Koszt i tokeny per tura agenta**: zapis zużycia i kosztu każdej tury. Widok per agent i per przebieg dla właściciela i adminów, suma na pulpicie.
9. ✅ **Skrzynka**: zakładka pulpitu z filtrami (wszystko, wzmianki, wątki, wymaga decyzji, aktywność agentów, przypomnienia, szkice, projekt). Pozycje mają stały `conversationId` i odpowiada się w miejscu, w panelu szczegółów.
10. ✅ **Szablony kanałów**: typ, widoczność, dokument startowy (canvas ze zmiennymi), agenci dodawani automatycznie, przypięte workflow i automatyzacje, TTL.
    - Wbudowane: Incydent, Nowa funkcja, Sprint, Projekt (home).
    - Szablony to nowy rodzaj elementu marketplace (`channel-template`).
11. ✅ **Dokument kanału (canvas)**: jeden dokument markdown na kanał. Ma historię wersji z przywracaniem, a zapis z oczekiwaną wersją wykrywa konflikt. Agenci edytują go przez narzędzia MCP (`canvas_get`, `canvas_set` z `expectedRevision`). Można go opublikować do bazy wiedzy.
12. ✅ **Karta reguł na bramce i PR-ze**: lista wymagań (min. akceptacji, wymagane role lub osoby, wymagane checki CI, „brak akceptacji agenta zamiast człowieka”), stan każdego i źródło reguły (organizacja, projekt, workflow). Bramka jest zablokowana, dopóki karta nie jest zielona.
    - Karta jest na kroku bramki w przebiegu i w panelu zadania; dla zadania powiązanego z PR-em GitHub (adres PR w źródle zadania) także karty bramek, które sprawdzają ten PR (z odnośnikiem do PR-a). Do GitHuba karta nie jest jeszcze publikowana (check run albo komentarz na PR-ze — do zrobienia).
    - Checki CI sprawdzają tylko commit lub PR z zaufanego źródła: konfiguracja węzła, zweryfikowany webhook albo PR powiązany z zadaniem. Bez takiego celu check z reguł organizacji lub projektu czeka (administrator może go uchylić, zatwierdzając bramkę).
13. ✅ **Czytelny przebieg pracy agenta**: wiersze w formacie czynność, obiekt, wynik („Edytował `src/pay.ts` +12 −3”, „Uruchomił testy: 2 błędy”), aktualizowane w miejscu. Błędy wyróżnione, odczyty i wyszukiwania zwinięte, przełącznik „surowy log”.

### Migracje v3 i fundamenty
Rezerwacja numerów migracji (pliki `NNN_<moduł>_<opis>.sql`, każdy moduł tylko w swoim zakresie):

| Moduł | Numery | Zakres zmian |
|---|---|---|
| core | 002 (użyty: `org_feature_flags`), 003–009 | flagi funkcji w podglądzie; rezerwa na zmiany w rdzeniu |
| chat | 103–109 | TTL i archiwizacja kanałów, poziomy powiadomień, obserwowanie i wyciszanie wątków, „Wyślij też na kanał”, przypomnienia |
| agents | 205–209 | przyczyna uruchomienia, „kto może mnie wołać”, `!off`, zużycie i koszt per tura, wiersze aktywności |
| marketplace | 301–304 | rodzaj `channel-template` (CHECK w `installations` i `marketplace_org_items`) |
| tasks | 402–409 | rezerwa |
| workflows | 503–509 | przyczyna uruchomienia, karta reguł bramki |
| automations | 604–609 | przyczyna uruchomienia |
| dashboard | 880–889 | stan skrzynki (przeczytane, załatwione) |
| canvas | 890–899 | dokument kanału i jego wersje |

Fundamenty, które już są w repo:
- Wspólne typy v3 w `packages/contracts`: `reminders.ts`, `chat-v3.ts`, `agents-v3.ts`, `gates.ts`, `canvas.ts`, `channel-templates.ts`, `inbox.ts`, `features.ts` oraz opcjonalne pola v3 w `domain.ts` (np. `provenance`, `invocationPolicy`, `ttlDays`, `notificationLevel`). Rodzaj `channel-template` jest w `MARKETPLACE_KINDS_V3`. Do `MARKETPLACE_KINDS` trafi razem z migracją marketplace 301.
- Szkielety modułów `canvas` (serwer `/api/canvas` i web), wykrywane automatycznie.
- Funkcje w podglądzie: `preview-features.json` (Skrzynka `inbox`, Dokument kanału `channel-canvas`), `GET /api/features`, `PUT /api/me/features/:id`, `PUT /api/orgs/:orgId/features/:id` (admin), serwis `features` na serwerze, w webie `useFeature(id)` i `<FeatureGate>`, karta Ustawienia → Eksperymentalne. Pozostałe punkty 15.1 są stabilne, bez flagi.
- Zależności: `cmdk` (MIT, paleta ⌘K) i `diff` (BSD-3-Clause, porównanie wersji dokumentu i statystyki +/− w aktywności agenta).

### 15.2 Później
- Pamięć agenta „core” (notatka wstrzykiwana na start, linki `[[slug]]`, graf z sierotami).
- Parowanie urządzeń przez QR + SAS.
- Agenci przez ACP (Codex, Goose, OpenCode) w Hive5 Core.
- Onboarding „kickoff” (wykrycie runtime'ów i powitanie agenta na #welcome).
- „Omawiane w” (backlinki z kanałów do zadań, PR-ów i dokumentów).
- Podgląd kontekstu przed wysłaniem do agenta.
- Agent prosi o kanał lub zasób, a właściciel zatwierdza.
- Snapshoty i karty agentów.
- Jednorazowe zadania JSON dla Hive5 Core.
- Lease obecności agentów (online / offline / nieznany).
- Sesje per wątek i grupowanie wzmianek.
- Większe tematy:
  - broker przepływu informacji (agent, który widział prywatny kanał, nie pisze szerzej);
  - czasowe, zakresowe uprawnienia agentów;
  - audyt z łańcuchem hashy i eksportem;
  - mobile offline-first z outboxem i bramką push;
  - huddle głosowe z agentami;
  - forum i RFC;
  - wiele organizacji w szynie po lewej.
