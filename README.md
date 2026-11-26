# Hive

Wieloosobowa aplikacja dla zespołu ludzi i agentów AI: czat (kanały, DM, wątki), agenci Claude,
zadania (kanban + Linear), workflow z bramkami akceptacji, automatyzacje, wiedza (second brain + MCP)
i marketplace. Centralny serwer (Docker na minipc) + klient desktop (Tauri 2; w przyszłości
iOS/Android z tego samego UI). UI działa też w przeglądarce.

- Specyfikacja produktu: [`docs/PLAN.md`](docs/PLAN.md)
- Architektura i konwencje dla autorów modułów: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Desktop (szczegóły techniczne): [`apps/desktop/README.md`](apps/desktop/README.md)

## Spis treści

1. [Wymagania](#wymagania)
2. [Szybki start (dev)](#szybki-start-dev)
3. [Skrypty](#skrypty)
4. [Produkcja na minipc (Docker + Tailscale)](#produkcja-na-minipc-docker--tailscale)
5. [Logowanie Google — tworzenie klienta OAuth](#logowanie-google--tworzenie-klienta-oauth)
6. [Aplikacja desktop](#aplikacja-desktop) — Linux, [Budowa na macOS](#budowa-na-macos), Windows, wydania z GitHub Actions
7. [Logowanie w aplikacji desktop](#logowanie-w-aplikacji-desktop)
8. [Połączenie konta Claude](#połączenie-konta-claude)
9. [Integracje: GitHub, Sentry, Linear](#integracje-github-sentry-linear)
10. [Bezpieczeństwo agentów](#bezpieczeństwo-agentów)
11. [Urządzenia (runnery)](#urządzenia-runnery)
12. [Agenci zewnętrzni przez MCP](#agenci-zewnętrzni-przez-mcp)
13. [Test e2e (smoke)](#test-e2e-smoke)

## Wymagania

- **Node 26** (np. przez `mise`) — serwer uruchamia pliki `.ts` bezpośrednio, bez kroku budowania.
- **Docker** + `docker compose` (Postgres 17 z pgvector; na minipc przez `sg docker -c '…'`).
- Do aplikacji desktop: **Rust stable** (rustup/mise) i biblioteki systemowe Tauri (niżej).

## Szybki start (dev)

```bash
npm ci
npm run db:up                 # postgres (pgvector/pg17) na 127.0.0.1:5442
cp .env.example .env          # ustaw SESSION_SECRET; ALLOW_DEV_LOGIN=1 do pracy lokalnej
npm run dev                   # API :3560 + UI (Vite) :5173 → http://127.0.0.1:5173
```

Z `ALLOW_DEV_LOGIN=1` ekran logowania ma formularz „logowanie testowe" (dowolny e-mail, bez hasła).
Pierwsza zalogowana osoba zostaje właścicielem organizacji, kolejne — członkami.
**Nigdy nie włączaj tego na serwerze dostępnym dla innych.**

## Skrypty

| skrypt | co robi |
|---|---|
| `npm run dev` | serwer (watch) + Vite |
| `npm run build` | build UI (`apps/web/dist`, serwowany przez serwer w produkcji) |
| `npm run typecheck` | TypeScript we wszystkich workspace'ach + pluginy |
| `npm test` | vitest: serwer (prawdziwy Postgres, osobna baza na plik testów), web (happy-dom), pakiety, pluginy |
| `npm start` | serwer produkcyjny (`node apps/server/src/main.ts`) |
| `npm run migrate` | zastosuj migracje bez startu serwera (serwer robi to też przy starcie) |
| `npm run smoke` | test e2e działającego serwera (HTTP + WebSocket, opcjonalnie zrzuty UI) |
| `npm run desktop:dev` / `desktop:build` | aplikacja Tauri (dev / paczki instalacyjne) |
| `npm run desktop:build:mac-universal` | paczka macOS uniwersalna (Apple Silicon + Intel) |

## Produkcja na minipc (Docker + Tailscale)

Stack `docker compose` (projekt `hive`): `hive-postgres` (wolumen `hive-pg`, tylko
`127.0.0.1:5442`) i `hive-server` (`127.0.0.1:3560`, wolumen `hive-data` = `/data`: konta
`CLAUDE_CONFIG_DIR` użytkowników, workspace'y agentów, elementy marketplace organizacji). Obraz
zawiera zbudowane UI, `git` i CLI `claude`.

```bash
# 1. konfiguracja (.env jest wspólny z dev; w kontenerze NODE_ENV=production i poniższe nadpisania)
#    SESSION_SECRET (≥ 32 znaki, np. `openssl rand -base64 48`), GOOGLE_CLIENT_ID/SECRET,
#    HIVE_ALLOWED_EMAILS (lub HIVE_ALLOWED_DOMAINS), HIVE_ORG_NAME
$EDITOR .env

# 2. budowa i start (migracje wykonują się przy starcie serwera)
sg docker -c 'docker compose -p hive up -d --build'
sg docker -c 'docker exec hive-server node apps/server/src/migrate-cli.ts'   # opcjonalnie: stan migracji
curl -s http://127.0.0.1:3560/api/health                                    # {"ok":true,...}

# 3. HTTPS w tailnecie
tailscale serve --bg --https=10000 http://127.0.0.1:3560
#    → https://host.example.ts.net:10000
```

Kontener zawsze ustawia (niezależnie od `.env`): `HIVE_BASE_URL` =
`${HIVE_PUBLIC_URL:-https://host.example.ts.net:10000}` i `ALLOW_DEV_LOGIN` =
`${HIVE_DOCKER_DEV_LOGIN:-0}`. Logowanie testowe w kontenerze można włączyć tymczasowo:
`HIVE_DOCKER_DEV_LOGIN=1 sg docker -c 'docker compose -p hive up -d'` (każdy w tailnecie może
wtedy zalogować się jako dowolny e-mail — wyłącz po teście).

**Sekrety poza środowiskiem procesu.** Kontener czyta `SESSION_SECRET` i `GOOGLE_CLIENT_SECRET` z
zamontowanego `.env` (`/run/secrets/hive-env`, `HIVE_SECRETS_FILE`), a w zmiennych środowiskowych
procesu są puste — agent nie odczyta ich przez `/proc/<pid>/environ`. `X-Forwarded-For` jest
zaufany tylko od loopbacku i sieci dockera (`HIVE_TRUST_PROXY`), więc limity logowania i webhooków
liczą się per prawdziwy adres klienta.

**Pierwsze logowanie w produkcji** (do zrobienia ręcznie): bez `GOOGLE_CLIENT_ID/SECRET` i
`HIVE_ALLOWED_EMAILS`/`HIVE_ALLOWED_DOMAINS` w `.env` nikt nie może się zalogować (logowanie testowe
jest w kontenerze wyłączone). Utwórz klienta OAuth (sekcja niżej), uzupełnij `.env` i uruchom
`sg docker -c 'docker compose -p hive up -d'`.

Aktualizacja: `git pull && sg docker -c 'docker compose -p hive up -d --build'`. Logi:
`sg docker -c 'docker logs -f hive-server'`. Kopia danych: wolumeny `hive_hive-pg` i `hive_hive-data`.

## Logowanie Google — tworzenie klienta OAuth

1. [Google Cloud Console](https://console.cloud.google.com/) → utwórz (lub wybierz) projekt.
2. **APIs & Services → OAuth consent screen** (Google Auth Platform → Branding/Audience):
   typ **External** (lub Internal dla Google Workspace), nazwa aplikacji „Hive", e-mail kontaktowy.
   Zakresy: `openid`, `email`, `profile` (nie wymagają weryfikacji). W trybie *Testing* dodaj
   adresy członków zespołu jako **Test users**.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application** (również dla aplikacji desktop — OAuth robi serwer),
   - Name: `Hive`,
   - **Authorized redirect URIs**: `https://host.example.ts.net:10000/auth/google/callback`
     (do pracy lokalnej możesz dodać też `http://localhost:3560/auth/google/callback`),
   - Authorized JavaScript origins: niepotrzebne.
4. Skopiuj **Client ID** i **Client secret** do `.env`:

   ```bash
   GOOGLE_CLIENT_ID=1234567890-abc.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=GOCSPX-...
   HIVE_ALLOWED_EMAILS=ala@firma.example,bartek@firma.example      # albo HIVE_ALLOWED_DOMAINS=firma.example
   ```

5. `sg docker -c 'docker compose -p hive up -d'` (przeładowanie konfiguracji). Puste listy
   dozwolonych = nikt nie może się zalogować. Pierwsza zalogowana osoba zostaje właścicielem
   organizacji; role zmienisz w Ustawienia → Organizacja.

## Aplikacja desktop

Aplikacja (`apps/desktop`, Tauri 2) ładuje to samo UI co przeglądarka i łączy się z serwerem
zespołu. Funkcje natywne: powiadomienia systemowe (wzmianki, DM, bramki akceptacji), licznik
nieprzeczytanych (badge + tray), zamykanie do traya, deep linki `hive://`, token sesji w pęku kluczy
systemu (Keychain / Credential Manager / Secret Service).

### Linux

```bash
sudo apt install -y libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev \
  librsvg2-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev libssl-dev libdbus-1-dev \
  build-essential curl wget file patchelf
npm ci
npm run desktop:dev      # okno z hot-reload (Vite :5173)
npm run desktop:build    # → apps/desktop/src-tauri/target/release/bundle/{deb,appimage,rpm}/
```

`desktop:dev` ładuje UI z `http://127.0.0.1:5173`. Serwer produkcyjny (Docker) wpuszcza ten adres
tylko jawnie: dopisz `HIVE_CORS_ORIGINS=http://127.0.0.1:5173` do `.env` i zrestartuj kontener —
albo w oknie dev wskaż lokalny serwer `npm run dev` (`http://127.0.0.1:3560`).

### Budowa na macOS

Paczkę macOS budujesz na swoim MacBooku (Apple Silicon). Jednorazowo:

1. **Xcode Command Line Tools**: `xcode-select --install`
2. **Rust** przez rustup i targety macOS:

   ```bash
   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh     # potem otwórz nowy terminal
   rustup target add aarch64-apple-darwin x86_64-apple-darwin          # x86_64 tylko dla wersji universal/Intel
   ```

3. **Node 26**: `brew install mise && mise use -g node@26` (albo `nvm install 26`, albo instalator z nodejs.org).
4. Kod i zależności:

   ```bash
   git clone <repo> hive && cd hive
   npm ci
   ```

Budowa:

```bash
npm run desktop:build                    # natywnie dla Apple Silicon (aarch64)
npm run desktop:build:mac-universal      # universal (Apple Silicon + Intel), wymaga obu targetów
# albo dla Intela: npm run desktop:build -- --target x86_64-apple-darwin
```

Wynik:

| build | `.app` | `.dmg` |
|---|---|---|
| natywny | `apps/desktop/src-tauri/target/release/bundle/macos/Hive.app` | `apps/desktop/src-tauri/target/release/bundle/dmg/Hive_0.1.0_aarch64.dmg` |
| universal | `apps/desktop/src-tauri/target/universal-apple-darwin/release/bundle/macos/Hive.app` | `…/universal-apple-darwin/release/bundle/dmg/Hive_0.1.0_universal.dmg` |

Instalacja: otwórz `.dmg` i przeciągnij **Hive** do **Applications** (deep linki `hive://` działają
dopiero z aplikacji w `/Applications`).

**Gatekeeper (aplikacja niepodpisana):** paczka jest podpisana tylko ad-hoc (bez certyfikatu Apple
Developer), więc macOS przy pierwszym uruchomieniu ją zablokuje. Wybierz jedno:

- w Finderze **prawy klik na Hive.app → Otwórz → Otwórz** (tylko za pierwszym razem), albo
- `xattr -cr /Applications/Hive.app` (usuwa atrybut kwarantanny po pobraniu), albo
- Ustawienia systemowe → Prywatność i ochrona → „Otwórz mimo to".

Pierwsze uruchomienie pyta o **adres serwera** — wpisz `https://host.example.ts.net:10000`
(Mac musi być w tym samym tailnecie: aplikacja Tailscale włączona). Adres zmienisz później
na ekranie logowania („zmień serwer").

Konfiguracja bundla macOS jest w `apps/desktop/src-tauri/tauri.conf.json` (`identifier`
`app.hive.desktop`, ikony z `icon.icns`, `bundle.macOS.minimumSystemVersion` 11.0, podpis ad-hoc
`signingIdentity: "-"`, schemat deep linków `hive`). Do dystrybucji poza zespołem potrzebny jest
certyfikat Developer ID i notaryzacja (sekrety `APPLE_*` w workflow wydań).

### Windows

Wymagania: Microsoft C++ Build Tools (MSVC), WebView2 (jest w Windows 10/11), Rust (rustup), Node 26.
`npm ci && npm run desktop:build` → `apps/desktop/src-tauri/target/release/bundle/{msi,nsis}/`.

### Wydania z GitHub Actions

`.github/workflows/release.yml` (tauri-apps/tauri-action) buduje macOS (aarch64 i x86_64), Windows
i Linux po wypchnięciu taga `v*` i dołącza paczki do **szkicu** GitHub Release:

```bash
git tag v0.1.0 && git push origin v0.1.0      # potem opublikuj szkic w zakładce Releases
```

Wymagany sekret repo: `TAURI_SIGNING_PRIVATE_KEY` (zawartość `~/.tauri/hive-updater.key`, klucz
wygenerowany przy konfiguracji; publiczny jest w `tauri.conf.json`) i pusty
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — wydania zawierają podpisane paczki aktualizacji i
`latest.json`, które serwer udostępnia aplikacjom pod `/api/desktop/updates/…`
(`HIVE_DESKTOP_UPDATE_MANIFEST_URL`). Opcjonalne: `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`,
`APPLE_PASSWORD`, `APPLE_TEAM_ID` (podpis + notaryzacja macOS).

## Logowanie w aplikacji desktop

Google nie pozwala logować się w osadzonym webview, dlatego:

1. Ekran logowania → **„Zaloguj przez Google"** otwiera **systemową przeglądarkę**
   (`/auth/google/start?client=desktop…` z PKCE).
2. Logujesz się w Google; serwer weryfikuje konto (lista dozwolonych) i przekierowuje z
   jednorazowym kodem (ważny 120 s) do aplikacji: przez lokalny port
   `http://127.0.0.1:<port>/auth/callback` (domyślnie) albo deep link `hive://auth?code=…`.
3. Aplikacja wymienia kod na token sesji (`POST /auth/exchange` z weryfikatorem PKCE) i zapisuje go
   w pęku kluczy systemu. Przeglądarkę można zamknąć.

Wylogowanie: menu użytkownika → Wyloguj (token jest unieważniany na serwerze).

## Połączenie konta Claude

Agenci działają na **koncie Claude osoby, w imieniu której pracują** (osoba wywołująca albo
właściciel automatyzacji) — każdy członek zespołu łączy własną subskrypcję (Pro/Max):

1. Ustawienia → **Konta AI** → **Połącz konto Claude**.
2. Kliknij link logowania (otwiera claude.ai), zaloguj się i zatwierdź dostęp.
3. Skopiuj wyświetlony **kod** i wklej go w oknie Hive → **Połącz**.

Panel pokazuje e-mail i plan konta oraz **limity** (okno 5 h, 7 dni, Opus/Sonnet: % użycia i czas
resetu; odświeżane co ~4 min). Dane logowania leżą na serwerze w
`/data/users/<id>/claude` (osobny `CLAUDE_CONFIG_DIR` na użytkownika), nigdy nie trafiają do
przeglądarki. Bez połączonego konta kroki agentów kończą się czytelnym błędem („połącz konto
Claude…"); w workflow taki krok można **uzupełnić ręcznie** i kontynuować przebieg.

## Integracje: GitHub, Sentry, Linear

Instalacja: **Marketplace → Aplikacje** (lub automatycznie jako zależność, np. agent Code Reviewer
instaluje GitHub). Konfiguracja (administrator): **Ustawienia → Integracje** — pola z manifestu
pluginu, sekrety są szyfrowane (AES-256-GCM, klucz z `SESSION_SECRET`) i nigdy nie są wyświetlane,
mapowanie projekt Hive ↔ repozytorium / projekt Sentry, adres webhooka do skopiowania,
„Testuj połączenie".

Adres webhooka (ten sam schemat dla wszystkich aplikacji):
`https://host.example.ts.net:10000/api/plugins/<github|sentry|linear>/webhook?org=<ID organizacji>`
(dokładny adres z ID jest w panelu). Alias zgodności: `/webhooks/<app>/<orgId>`.

> `tailscale serve` jest dostępny tylko w tailnecie — GitHub/Sentry/Linear nie dostarczą webhooków,
> dopóki serwer nie ma publicznego adresu (np. `tailscale funnel --bg --https=10000 http://127.0.0.1:3560`
> — świadoma decyzja, wystawia aplikację do internetu; podpisy webhooków są weryfikowane).

| aplikacja | ustawienia | webhook |
|---|---|---|
| **GitHub** | `token` — fine-grained PAT (repo: *Pull requests* RW, *Contents* R, *Metadata* R) lub token GitHub App; `webhookSecret`; `defaultRepo` (`owner/repo`); `apiUrl` dla GitHub Enterprise | repo → Settings → Webhooks → Payload URL = adres wyżej, Content type `application/json`, Secret = `webhookSecret`, zdarzenia: *Pull requests* |
| **Sentry** | `authToken` (Internal Integration: *Issue & Event* R/W, *Project* R, *Organization* R); `org` (slug organizacji); `webhookSecret` = Client Secret integracji; `baseUrl` dla self-hosted | Settings → Developer Settings → Internal Integration → Webhook URL = adres wyżej, zaznacz *issue* (i alert rules → „Send a notification via <integracja>") |
| **Linear** | `apiKey` (Settings → API → Personal API keys); `team` (klucz zespołu, np. `ENG`); mapowanie projektów i statusów; `webhookSecret`; `pushStatus`; `syncIntervalMinutes` | Settings → API → Webhooks → URL = adres wyżej, zdarzenia *Issues* i *Comments*; zadania pojawiają się na tablicy (sync dwukierunkowy statusu + okresowy pull) |

Gotowe automatyzacje w Marketplace: „Nowy błąd w Sentry → zadanie + workflow bugfix", „Nowy PR →
Code Reviewer", „Codzienny digest o 9:00" — po instalacji uzupełnij ich ustawienia (Marketplace →
element → **Ustawienia**: projekt, kanał). Do tego czasu automatyzacja jest wyłączona i oznaczona
„Wymaga konfiguracji"; po zapisaniu ustawień włącza się sama.

Repozytorium projektu (git worktree zadań agentów): **Ustawienia → Projekty → projekt** (repozytorium
GitHub, gałąź domyślna, mapowania Linear/Sentry, archiwizacja) albo **Integracje → GitHub →
Repozytoria projektów**. Prywatne repozytoria są klonowane tokenem GitHub organizacji (przekazywanym
gitowi tylko przez środowisko, nigdy w URL ani `.git/config`); agent w worktree może też wypchnąć
gałąź (`git push`, helper poświadczeń czyta `$HIVE_GIT_TOKEN`).

## Bezpieczeństwo agentów

- **Sandbox systemu plików** (plugin `claude` 1.1.0): narzędzia Read/Glob/Grep/LS/Edit/Write działają
  wyłącznie w katalogu roboczym przebiegu; dane innych użytkowników (`HIVE_DATA_DIR/users`), kod
  serwera, `.env`, plik sekretów i `/proc` są zablokowane w każdym trybie uprawnień (hook
  PreToolUse — działa też wbrew regułom `allow` z `.claude/settings.json` repozytorium). Polecenia
  Bash są skanowane pod kątem tych ścieżek (heurystyka). `WebFetch` wymaga akceptacji (w trybie
  tylko do odczytu jest niedostępny).
- Pełna izolacja (osobny uid / kontener na przebieg) to kolejny krok — do tego czasu przyznawaj
  tryb „Pełne uprawnienia" tylko zaufanym agentom.
- Przebiegi agentów z rozmów prywatnych widzi tylko osoba uruchamiająca, administratorzy i osoby z
  dostępem do danego kanału; automatyzacje dostają tylko zdarzenia, które widzi ich właściciel.

## Urządzenia (runnery)

Agent może działać na serwerze albo na urządzeniu użytkownika (**Ustawienia → Urządzenia**: lista
z statusem online, udostępnianie osobom, usuwanie). Runner agenta: „Serwer", „Moje urządzenie"
(dowolne online) albo konkretne urządzenie. Gdy urządzenie jest offline, przebieg czeka
(`waiting_for_runner`) — startuje sam po powrocie urządzenia albo przenosisz go przyciskiem
**„Przenieś na serwer"**. Urządzenie łączy się z `wss://…/ws/runner` tokenem urządzenia (protokół
`run.start / run.steer / run.interrupt` + strumień zdarzeń w tym samym formacie co runner serwerowy,
`packages/contracts/src/runners.ts`); runner wbudowany w aplikację desktop powstanie w kolejnej
iteracji.

Eksperymentalny runtime terminalowy **herdr-core** (`hc`, JSON-RPC po unix sockecie) jest
zaimplementowany jako adapter (`apps/server/src/modules/agents/runtimes/herdr.ts`), domyślnie
wyłączony (`HIVE_EXPERIMENTAL_HERDR=1`).

## Agenci zewnętrzni przez MCP

Serwer MCP `hive` (`POST /mcp`, streamable HTTP) udostępnia wiedzę, pamięć, projekty i zadania
każdemu agentowi zgodnemu z MCP. Token: **Wiedza → MCP** (lub Ustawienia → Tokeny API). Przykład dla
Claude Code:

```bash
claude mcp add --transport http hive https://host.example.ts.net:10000/mcp \
  --header "Authorization: Bearer <token>"
```

## Test e2e (smoke)

`scripts/e2e-smoke.ts` sprawdza działający serwer przez HTTP + WebSocket: logowanie dwóch (trzech)
użytkowników, kanał publiczny i prywatny z wiadomościami w czasie rzeczywistym, wątek, DM, zadanie z
wątku (z transkryptem), przeniesienie na kanbanie, instalację Code Reviewera z zależnościami,
workflow *Feature delivery* (krok agenta bez konta Claude kończy się czytelnym błędem → uzupełnienie
ręczne → bramka akceptacji → zatwierdzenie), dokument wiedzy (wyszukiwanie + `/mcp`) i automatyzację.

```bash
# serwer z ALLOW_DEV_LOGIN=1 na ŚWIEŻEJ bazie (pierwszy użytkownik skryptu musi być właścicielem)
HIVE_URL=http://127.0.0.1:3560 npm run smoke
npm run smoke -- --screenshots /tmp/hive-shots    # + zrzuty UI (Playwright, systemowy Chrome; jasny/ciemny, desktop/telefon)
```
