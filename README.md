# Hive5

Wieloosobowa aplikacja dla zespołu ludzi i agentów AI: pulpit „co teraz ważne", czat (kanały, DM,
wątki), agenci Claude, wspólne limity Claude i zlecanie pracy w zespole, zadania (kanban + Linear),
workflow z bramkami akceptacji, automatyzacje, wiedza (second brain + MCP) i marketplace. Centralny serwer (Docker na minipc) + klient desktop (Tauri 2; w przyszłości
iOS/Android z tego samego UI). UI działa też w przeglądarce.

- Specyfikacja produktu: [`docs/PLAN.md`](docs/PLAN.md)
- Architektura i konwencje dla autorów modułów: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Hive5 Core (daemon agentów, runner urządzeń): [`docs/HIVE5-CORE.md`](docs/HIVE5-CORE.md)
- Desktop (szczegóły techniczne): [`apps/desktop/README.md`](apps/desktop/README.md)
- Wdrożenie Docker: [`docker/README.md`](docker/README.md)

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
10. [Webhooki czy odpytywanie (polling)](#webhooki-czy-odpytywanie-polling)
11. [Hive5 Core — runtime agentów](#hive5-core--runtime-agentów)
12. [Bezpieczeństwo agentów](#bezpieczeństwo-agentów)
13. [Urządzenia (runnery) i parowanie](#urządzenia-runnery-i-parowanie)
14. [Załączniki i pliki](#załączniki-i-pliki)
15. [Wyszukiwanie semantyczne w wiedzy](#wyszukiwanie-semantyczne-w-wiedzy)
16. [A2A — agenci innych systemów](#a2a--agenci-innych-systemów)
17. [Agenci zewnętrzni przez MCP](#agenci-zewnętrzni-przez-mcp)
18. [Test e2e (smoke)](#test-e2e-smoke)
19. [Pulpit](#pulpit)
20. [Limity zespołu i zlecanie wykonania](#limity-zespołu-i-zlecanie-wykonania)
21. [Nowości v3](#nowości-v3)
22. [CI](#ci)

## Wymagania

- **Node 26** (dokładna wersja w `.node-version`, npm z pola `packageManager`; np. przez `mise`) — serwer
  uruchamia pliki `.ts` bezpośrednio, bez kroku budowania. Zależności mają dokładne wersje (bez `^`),
  instalacja zawsze przez `npm ci` z `package-lock.json`.
- **Docker** + `docker compose` (Postgres 17 z pgvector; na minipc przez `sg docker -c '…'`).
- **Rust stable** (rustup/mise): Hive5 Core (`crates/hive5-core`) i aplikacja desktop (+ biblioteki
  systemowe Tauri, niżej). Obraz Dockera buduje Hive5 Core sam (etap `rust`).

## Szybki start (dev)

```bash
npm ci
npm run db:up                 # postgres (pgvector/pg17) na 127.0.0.1:5442
cp .env.example .env          # ustaw SESSION_SECRET; ALLOW_DEV_LOGIN=1 do pracy lokalnej
npm run core:build            # (opcjonalnie) Hive5 Core — `npm run dev` uruchomi go sam
npm run dev                   # API :3560 + UI (Vite) :5173 + Hive5 Core (data/core) → http://127.0.0.1:5173
```

`npm run dev` startuje też daemon Hive5 Core (stan `data/core`, gniazdo
`data/core/run/hive5-core.sock`), jeśli binarka jest zbudowana — przebiegi agentów idą wtedy tą samą
ścieżką co w produkcji. Bez binarki (albo z `HIVE_DEV_CORE=0`) agenci działają w procesie serwera
(Agent SDK).

Z `ALLOW_DEV_LOGIN=1` ekran logowania ma formularz „logowanie testowe" (dowolny e-mail, bez hasła).
Pierwsza zalogowana osoba zostaje właścicielem organizacji, kolejne — członkami.
**Nigdy nie włączaj tego na serwerze dostępnym dla innych.**

## Skrypty

| skrypt | co robi |
|---|---|
| `npm run dev` | serwer (watch) + Vite + Hive5 Core (gdy zbudowany) |
| `npm run build` | build UI (`apps/web/dist`, serwowany przez serwer w produkcji) |
| `npm run typecheck` | TypeScript we wszystkich workspace'ach + pluginy |
| `npm run lint` / `lint:fix` | ESLint (typescript-eslint, react-hooks, granice modułów `hive/module-boundaries`) |
| `npm run format` / `format:check` | Prettier (bez Markdown i HTML, zob. `.prettierignore`) |
| `npm run check` | typecheck + lint + format:check + testy bez bazy (`test:unit`: web i pakiety) |
| `npm test` | vitest: serwer (prawdziwy Postgres, osobna baza na plik testów), web (happy-dom), pakiety, pluginy |
| `npm start` | serwer produkcyjny (`node apps/server/src/main.ts`) |
| `npm run migrate` | zastosuj migracje bez startu serwera (serwer robi to też przy starcie) |
| `npm run smoke` | test e2e działającego serwera (HTTP + WebSocket, załączniki, wyszukiwanie semantyczne, A2A, runner urządzenia; opcjonalnie zrzuty UI) |
| `npm run core:build` / `core:test` | Hive5 Core: `cargo build --release` / `cargo test` (`crates/hive5-core`) |
| `npm run core:sidecar` | Hive5 Core jako sidecar aplikacji desktop (`apps/desktop/src-tauri/binaries/hive5-core-<triple>`) |
| `npm run desktop:dev` / `desktop:build` | aplikacja Tauri (dev / paczki instalacyjne) |
| `npm run desktop:build:mac-universal` | paczka macOS uniwersalna (Apple Silicon + Intel) |

## Produkcja na minipc (Docker + Tailscale)

Stack `docker compose` (projekt `hive`): `hive-postgres` (wolumen `hive-pg`, tylko
`127.0.0.1:5442`) i `hive-server` (`127.0.0.1:3560`, wolumen `hive-data` = `/data`: konta
`CLAUDE_CONFIG_DIR` użytkowników, workspace'y agentów, elementy marketplace organizacji). Obraz
zawiera zbudowane UI, `git`, CLI `claude` i daemon **Hive5 Core** (`hive5-core`, uruchamiany przez
`docker/hive-entrypoint.sh` jako root z pustym środowiskiem; każdy użytkownik Hive5 dostaje osobny
uid dla swoich sesji agentów). Szczegóły procesów i uprawnień: [`docker/README.md`](docker/README.md).

```bash
# 1. konfiguracja (.env jest wspólny z dev; w kontenerze NODE_ENV=production i poniższe nadpisania)
#    SESSION_SECRET (≥ 32 znaki, np. `openssl rand -base64 48`), GOOGLE_CLIENT_ID/SECRET,
#    HIVE_ALLOWED_EMAILS (lub HIVE_ALLOWED_DOMAINS), HIVE_ORG_NAME
$EDITOR .env

#    POSTGRES_PASSWORD: dla istniejącej instalacji wygeneruj i zastosuj hasło bazy (dane zostają):
docker/rotate-postgres-password.sh     # ALTER USER przez stdin, aktualizuje DATABASE_URL/TEST_DATABASE_URL w .env
#    (bez POSTGRES_PASSWORD compose się nie uruchomi; w produkcji serwer odmawia startu z domyślnym
#    albo krótkim hasłem — sesje agentów dzielą sieć kontenera, hasło bazy jest jedyną barierą)

# 2. budowa i start (migracje wykonują się przy starcie serwera)
sg docker -c 'docker compose -p hive up -d --build'
sg docker -c 'docker exec hive-server node apps/server/src/migrate-cli.ts'   # opcjonalnie: stan migracji
curl -s http://127.0.0.1:3560/api/health                                    # {"ok":true,...}
sg docker -c 'docker logs hive-server 2>&1 | grep hive5-core'                # "hive5-core listening on /run/hive5-core/hive5-core.sock"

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
   typ **External** (lub Internal dla Google Workspace), nazwa aplikacji „Hive5", e-mail kontaktowy.
   Zakresy: `openid`, `email`, `profile` (nie wymagają weryfikacji). W trybie *Testing* dodaj
   adresy członków zespołu jako **Test users**.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application** (również dla aplikacji desktop — OAuth robi serwer),
   - Name: `Hive5`,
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
nieprzeczytanych (badge + tray), zamykanie do traya, deep linki `hive5://`, token sesji w pęku kluczy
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

Budowa (najpierw powstaje sidecar **Hive5 Core** — `cargo build` z `crates/hive5-core`, kopiowany do
`apps/desktop/src-tauri/binaries/hive5-core-<triple>`; dla `universal` oba targety sklejane przez `lipo`):

```bash
npm run core:sidecar                     # opcjonalnie osobno (desktop:build robi to sam)
npm run desktop:build                    # natywnie dla Apple Silicon (aarch64)
npm run desktop:build:mac-universal      # universal (Apple Silicon + Intel), wymaga obu targetów
# albo dla Intela: npm run desktop:build -- --target x86_64-apple-darwin
```

Wynik:

| build | `.app` | `.dmg` |
|---|---|---|
| natywny | `apps/desktop/src-tauri/target/release/bundle/macos/Hive5.app` | `apps/desktop/src-tauri/target/release/bundle/dmg/Hive5_0.1.0_aarch64.dmg` |
| universal | `apps/desktop/src-tauri/target/universal-apple-darwin/release/bundle/macos/Hive5.app` | `…/universal-apple-darwin/release/bundle/dmg/Hive5_0.1.0_universal.dmg` |

Instalacja: otwórz `.dmg` i przeciągnij **Hive5** do **Applications** (deep linki `hive5://` działają
dopiero z aplikacji w `/Applications`). Sidecar `hive5-core` jest w `Hive5.app/Contents/MacOS/` —
aplikacja uruchamia go sama (albo używa już działającego daemona w tej samej lub nowszej wersji).
`HIVE_DESKTOP_SIDECAR=0 npm run desktop:build` buduje aplikację bez sidecara (tylko klient serwera).

**Gatekeeper (aplikacja niepodpisana):** paczka jest podpisana tylko ad-hoc (bez certyfikatu Apple
Developer), więc macOS przy pierwszym uruchomieniu ją zablokuje. Wybierz jedno:

- w Finderze **prawy klik na Hive5.app → Otwórz → Otwórz** (tylko za pierwszym razem), albo
- `xattr -cr /Applications/Hive5.app` (usuwa atrybut kwarantanny po pobraniu), albo
- Ustawienia systemowe → Prywatność i ochrona → „Otwórz mimo to".

Pierwsze uruchomienie pyta o **adres serwera** — wpisz `https://host.example.ts.net:10000`
(Mac musi być w tym samym tailnecie: aplikacja Tailscale włączona). Adres zmienisz później
na ekranie logowania („zmień serwer").

Konfiguracja bundla macOS jest w `apps/desktop/src-tauri/tauri.conf.json` (`identifier`
`app.hive5.desktop`, ikony z `icon.icns`, `bundle.macOS.minimumSystemVersion` 11.0, podpis ad-hoc
`signingIdentity: "-"`, schemat deep linków `hive`). Do dystrybucji poza zespołem potrzebny jest
certyfikat Developer ID i notaryzacja (sekrety `APPLE_*` w workflow wydań).

### Windows

Wymagania: Microsoft C++ Build Tools (MSVC), WebView2 (jest w Windows 10/11), Rust (rustup), Node 26.
`npm ci && npm run desktop:build` → `apps/desktop/src-tauri/target/release/bundle/{msi,nsis}/`.
Na Windows aplikacja jest na razie **bez Hive5 Core** (daemon nie ma jeszcze transportu named pipe):
działa jako klient serwera, agenci pracują na serwerze albo na innych urządzeniach.

### Wydania z GitHub Actions

`.github/workflows/release.yml` (tauri-apps/tauri-action) buduje macOS (aarch64 i x86_64), Windows
i Linux po wypchnięciu taga `v*` i dołącza paczki do **szkicu** GitHub Release:

```bash
git tag v0.1.0 && git push origin v0.1.0      # potem opublikuj szkic w zakładce Releases
```

Wymagany sekret repo: `TAURI_SIGNING_PRIVATE_KEY` (zawartość `~/.tauri/hive-updater.key`, klucz
wygenerowany przy konfiguracji; publiczny jest w `tauri.conf.json`) i pusty
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — wydania zawierają podpisane paczki aktualizacji i
`latest.json`. Aplikacja sprawdza aktualizacje na **skonfigurowanym serwerze Hive5**
(`<serwer>/api/desktop/updates/{{target}}/{{arch}}/{{current_version}}`; serwer pośredniczy w
`latest.json` przez `HIVE_DESKTOP_UPDATE_MANIFEST_URL`, D23; kanał „Podgląd” w Ustawienia →
Aplikacja dodaje `?channel=preview` i dostaje też `latest-preview.json` /
`HIVE_DESKTOP_UPDATE_PREVIEW_MANIFEST_URL`, `apps/desktop/README.md`), paczki weryfikuje kluczem
publicznym z `tauri.conf.json`. Stały adres manifestu na etapie budowania ustawia zmienna
repozytorium `HIVE_UPDATER_ENDPOINT` (https, wolno użyć `{{target}}`, `{{arch}}`,
`{{current_version}}`), lokalnie `npx tauri build --config '{"plugins":{"updater":{"endpoints":["https://…"]}}}'`.
Gdy repozytorium lub jego wydania będą publiczne, można tam wpisać
`https://github.com/mateuszpalak/hive5/releases/latest/download/latest.json`.
Opcjonalne: `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`,
`APPLE_PASSWORD`, `APPLE_TEAM_ID` (podpis + notaryzacja macOS). Paczki macOS i Linux zawierają
sidecar Hive5 Core; do wydania dołączane są też same binarki `hive5-core-<platforma>.tar.gz`
(runner bez aplikacji: serwer CI, drugi komputer).

Bramki wydania: tag musi być równy wersji z `apps/desktop/package.json`, `tauri.conf.json` i
`src-tauri/Cargo.toml` (inaczej nic się nie buduje); przy sekretach Apple aplikacja macOS musi
przejść `codesign --verify`, a po notaryzacji także `spctl --assess` i `stapler validate`.
Czerwony przebieg = nie publikuj szkicu. Ostatni krok dołącza `SHA256SUMS.txt` ze skrótami
wszystkich plików wydania.

## Logowanie w aplikacji desktop

Google nie pozwala logować się w osadzonym webview, dlatego:

1. Ekran logowania → **„Zaloguj przez Google"** otwiera **systemową przeglądarkę**
   (`/auth/google/start?client=desktop…` z PKCE).
2. Logujesz się w Google; serwer weryfikuje konto (lista dozwolonych) i przekierowuje z
   jednorazowym kodem (ważny 120 s) do aplikacji: przez lokalny port
   `http://127.0.0.1:<port>/auth/callback` (domyślnie) albo deep link `hive5://auth?code=…`.
3. Aplikacja wymienia kod na token sesji (`POST /auth/exchange` z weryfikatorem PKCE) i zapisuje go
   w pęku kluczy systemu. Przeglądarkę można zamknąć.

Wylogowanie: menu użytkownika → Wyloguj (token jest unieważniany na serwerze).

## Połączenie konta Claude

Agenci działają na **koncie Claude osoby, w imieniu której pracują** (osoba wywołująca albo
właściciel automatyzacji) — każdy członek zespołu łączy własną subskrypcję (Pro/Max):

1. Ustawienia → **Konta AI** → **Połącz konto Claude**.
2. Kliknij link logowania (otwiera claude.ai), zaloguj się i zatwierdź dostęp.
3. Skopiuj wyświetlony **kod** i wklej go w oknie Hive5 → **Połącz**.

Panel pokazuje e-mail i plan konta oraz **limity** (okno 5 h, 7 dni, Opus/Sonnet: % użycia i czas
resetu; odświeżane co ~4 min). Dane logowania leżą na serwerze w
`/data/users/<id>/claude` (osobny `CLAUDE_CONFIG_DIR` na użytkownika), nigdy nie trafiają do
przeglądarki. Bez połączonego konta kroki agentów kończą się czytelnym błędem („połącz konto
Claude…"); w workflow taki krok można **uzupełnić ręcznie** i kontynuować przebieg.

## Integracje: GitHub, Sentry, Linear

Instalacja: **Marketplace → Aplikacje** (lub automatycznie jako zależność, np. agent Code Reviewer
instaluje GitHub). Konfiguracja (administrator): **Ustawienia → Integracje** — pola z manifestu
pluginu, sekrety są szyfrowane (AES-256-GCM, klucz z `SESSION_SECRET`) i nigdy nie są wyświetlane,
mapowanie projekt Hive5 ↔ repozytorium / projekt Sentry, adres webhooka do skopiowania,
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

## Webhooki czy odpytywanie (polling)

Webhooki wymagają publicznego adresu serwera. Bez niego (sam tailnet) wersje **1.1.0** aplikacji
GitHub, Sentry i Linear potrafią **odpytywać** API integracji:

- **Ustawienia → Integracje → aplikacja → Odpytywanie** (administrator): włącz, wybierz interwał,
  „Sprawdź teraz". Zdarzenia z odpytywania mają te same nazwy, dane i klucze deduplikacji co
  webhooki, więc zasilają wszystkie istniejące automatyzacje. Pierwsze odpytanie tylko zapamiętuje
  stan (nie odpala niczego wstecz); pozycja jest zapisywana, błędy wydłużają odstęp.
- albo per automatyzacja: wyzwalacz **„Odpytywanie"** w edytorze automatyzacji.
- Karta integracji pokazuje tryb: **Webhook / Odpytywanie / Webhook + odpytywanie**, ostatnią dostawę
  i błędy. To samo zdarzenie z webhooka i z odpytywania uruchamia automatyzację **raz**.

| aplikacja | co odpytuje |
|---|---|
| GitHub | PR-y: otwarte / zamknięte / nowe commity |
| Sentry | nowe błędy (issues) |
| Linear | utworzone / zmienione zadania |

Niezawodność (ta sama wersja 1.1.0): akcje workflow mają klucz idempotencji — po awarii serwera Hive5
sprawdza w integracji, czy akcja już się wykonała (ukryty znacznik w komentarzu GitHub, referencja
`hive:` w Sentry, deterministyczne id w Linear); gdy nie da się tego ustalić, krok trafia do
**„Sprawdź ręcznie"** (Ponów / Oznacz jako wykonane / Odrzuć). Pominięte uruchomienia z harmonogramu
są nadrabiane (opcja „Po przestoju serwera": pomiń / raz / wszystkie, maks. 24). Starsze instalacje
1.0.0 zaktualizuj w **Marketplace**.

## Hive5 Core — runtime agentów

`hive5-core` (Rust, `crates/hive5-core`, bez zależności od herdr) to daemon, w którym działają sesje
agentów Claude Code (`claude -p` w trybie stream-json) i terminale (PTY). Sesje przeżywają rozłączenie
klienta i restart serwera Hive5; zdarzenia mają globalny `seq` i są odtwarzane po ponownym
połączeniu. Protokół: JSON-RPC 2.0 po unix sockecie (schemat OpenRPC:
`crates/hive5-core/schema/hive5-core.openrpc.json`), klient TS: `packages/hive5-core-client`.

- **Na serwerze** (Docker): przebiegi agentów idą przez daemon w kontenerze `hive-server`
  (`HIVE_AGENT_RUNTIME=auto|core|sdk`; `auto` = daemon, gdy odpowiada, inaczej wbudowany Agent SDK).
  Każdy użytkownik ma osobny uid sesji (`HIVE5_CORE_RUN_AS=1`), czyste środowisko bez sekretów
  serwera, własny workspace; ustawienia `.claude/` repozytorium nie są ładowane (`--setting-sources`
  puste, skille agenta jako lokalny plugin). Zgody narzędzi (tryb „pytaj najpierw") trafiają do
  Hive5 jako prośby o akceptację. Restart `hive-server` nie przerywa pracy agentów.
- **Na urządzeniu**: ten sam daemon w trybie runnera (sidecar aplikacji desktop albo samodzielna
  binarka) wykonuje zlecenia z serwera na lokalnych repozytoriach, lokalnym logowaniu Claude Code i
  limitach użytkownika.
- CLI: `hive5-core server start|status|stop`, `hive5-core ls`, `hive5-core run "…"`,
  `hive5-core attach <sesja>`, `hive5-core approve`, `hive5-core pair`, `hive5-core runner`.
- **Windows:** transport po nazwanym potoku (`\\.\pipe\hive5-core-<użytkownik>`, dostęp tylko dla
  właściciela, bez klientów zdalnych), terminale przez ConPTY; aplikacja desktop dla Windows ma
  sidecar jak macOS/Linux.
- **Terminale i podgląd sesji (desktop):** Ustawienia → Urządzenia → To urządzenie → „Sesje na tym
  urządzeniu": „Nowy terminal" (w zmapowanym repozytorium), podgląd na żywo, „Steruj" i „Przejmij
  sterowanie" (wymuszone), transkrypt sesji agenta.

```bash
npm run core:build && crates/hive5-core/target/release/hive5-core --version
npm run core:test
```

## Bezpieczeństwo agentów

- **Hive5 Core na serwerze**: sesja agenta działa jako osobny użytkownik systemowy (uid z puli
  20000–29999 per użytkownik Hive5), z `no_new_privs`, bez sekretów serwera w środowisku, z dostępem
  tylko do swojego workspace'u i swojego katalogu logowania Claude (`/data` nie da się listować).
  Daemon przekazuje sesji jej katalogi bez podążania za dowiązaniami symbolicznymi; daemon
  działający jako root nigdy nie uruchamia procesu jako root (terminale serwerowe są wyłączone),
  stanu sesji, do którego mógłby sięgnąć uid sesji, nie traktuje jako zaufanego, a `claude`
  wybiera z własnego `PATH`. Sandbox bubblewrap (`HIVE5_CORE_SANDBOX=auto|bwrap`) działa tylko tam,
  gdzie są nieuprzywilejowane przestrzenie nazw użytkownika — w Dockerze nie (produkcja:
  `HIVE5_CORE_SANDBOX=none`); dlatego hasło bazy jest obowiązkowe i generowane.
- **Zdalni agenci A2A** łączą się tylko z adresami publicznymi (bez loopback, sieci prywatnych,
  link-local, CGNAT/Tailscale), przekierowania poza origin karty są blokowane, a dane logowania idą
  wyłącznie do originu karty. Wyjątki: `HIVE_A2A_ALLOWED_PRIVATE_HOSTS=host1,host2`.
- **Parametry odpytywania** automatyzacji widzą tylko niejawne ustawienia integracji (bez tokenów),
  a błędy odpytywania są czyszczone z wartości sekretów, zanim trafią do bazy i do organizacji.
- **Sandbox systemu plików** (plugin `claude` 1.1.0+, runtime Agent SDK): narzędzia Read/Glob/Grep/LS/Edit/Write działają
  wyłącznie w katalogu roboczym przebiegu; dane innych użytkowników (`HIVE_DATA_DIR/users`), kod
  serwera, `.env`, plik sekretów i `/proc` są zablokowane w każdym trybie uprawnień (hook
  PreToolUse — działa też wbrew regułom `allow` z `.claude/settings.json` repozytorium). Polecenia
  Bash są skanowane pod kątem tych ścieżek (heurystyka). `WebFetch` wymaga akceptacji (w trybie
  tylko do odczytu jest niedostępny).
- Tryb „Pełne uprawnienia" przyznawaj tylko zaufanym agentom — agent może wtedy uruchamiać dowolne
  polecenia w swoim workspace bez pytania.
- Przebiegi agentów z rozmów prywatnych widzi tylko osoba uruchamiająca, administratorzy i osoby z
  dostępem do danego kanału; automatyzacje dostają tylko zdarzenia, które widzi ich właściciel.

## Urządzenia (runnery) i parowanie

Agent może działać na serwerze albo na urządzeniu użytkownika. Runner agenta (w jego ustawieniach,
nadpisywany per krok workflow / rozmowę): **„Serwer"**, **„Moje urządzenie"** (dowolne online) albo
konkretne urządzenie. Gdy urządzenie jest offline, przebieg czeka (`waiting_for_runner`) — z nazwą
urządzenia, przyciskami **„Wznów"** i **„Przenieś na serwer"**.

**Aplikacja desktop (macOS / Linux):** Ustawienia → **Urządzenia → To urządzenie** →
**„Sparuj"** (jedno kliknięcie, potwierdzenie kodu) → przełącznik **„Udostępniaj to urządzenie"**.
Tam też: stan runnera, lokalne logowanie Claude Code (`claude auth login` na tym komputerze),
mapowanie **projekt → lokalne repozytorium** (wybór folderu), „Działaj w tle po zamknięciu
aplikacji", lokalne sesje z akceptacją/odrzuceniem zgód, rozparowanie i lista osób, którym
udostępniasz urządzenie.

Runner można wybrać per przebieg: w formularzu „Zleć zadanie" agenta, w kroku workflow („Gdzie
działa agent"), w akcji automatyzacji, przy przypisaniu zadania agentowi i per rozmowa w czacie
(lista w nagłówku rozmowy — dotyczy agentów odpowiadających Tobie). Udostępnienie urządzenia osobie
obejmuje jej agentów (przebieg zawsze działa w imieniu osoby).

Parowanie przez kod/link pokazuje adres IP i czas prośby oraz ostrzeżenie o nowym urządzeniu; z
linku trzeba przepisać kod widoczny na urządzeniu. Urządzenie sparowane w ten sposób dostaje
przebiegi „Moje urządzenie" dopiero po zaznaczeniu „To mój komputer" (lub przełączeniu na liście
urządzeń). Na urządzeniu dwa równoległe przebiegi tego samego projektu nie edytują jednej kopii:
drugi dostaje własny git worktree (`<stan>/worktrees/<przebieg>`).

**Bez aplikacji (serwer, drugi komputer, CI):**

```bash
hive5-core pair --server https://host.example.ts.net:10000 --name "Laptop Ali"
#   → wypisze adres i kod; potwierdź go w Hive5: Ustawienia → Urządzenia → „Sparuj kodem"
#     (albo otwórz link ?pair=<kod>)
hive5-core runner --project <id projektu>=/home/ala/src/repo   # daemon + runner na pierwszym planie
```

Token urządzenia jest wydawany raz (plik `0600` w katalogu stanu albo pęk kluczy w desktopie).
Protokół `/ws/runner` v2: numerowane zdarzenia z potwierdzeniami, wznowienie po zerwaniu
połączenia (2 min), kolejkowanie steer i decyzji, przekazywanie **próśb o zgodę narzędzi** —
decyduje osoba, która uruchomiła przebieg. Przebiegi na urządzeniu przeżywają restart serwera Hive5.
Narzędzia Hive5 (wiedza, zadania, czat) urządzenie dostaje przez `/mcp/run` z tokenem przebiegu;
załączniki — przez podpisane linki (1 h, odświeżane przy wznowieniu).

## Załączniki i pliki

Czat przyjmuje pliki: spinacz w polu wiadomości, wklejenie zrzutu ekranu, przeciągnięcie na rozmowę
(do 10 plików na wiadomość, limit rozmiaru `HIVE_ATTACHMENT_MAX_BYTES`, domyślnie 25 MiB). Obrazy
mają miniatury i podgląd (strzałki, gest, Esc), audio/wideo odtwarzacz, pozostałe — kartę pliku.
Typ pliku jest rozpoznawany z zawartości; HTML/SVG/JS zawsze są pobierane, nie wyświetlane.

- Dostęp = prawo odczytu kanału (sprawdzane przy każdym pobraniu; usunięcie z kanału od razu
  odbiera dostęp). Podpisane linki (`HIVE_ATTACHMENT_URL_TTL_S`, domyślnie 300 s) służą do otwarcia
  w przeglądarce systemowej i dla runnerów.
- **Pliki** (górne menu): wyszukiwarka plików ze wszystkich dostępnych rozmów, filtr typu,
  podgląd i „Pokaż w rozmowie". Wyszukiwanie w czacie znajduje też treść plików tekstowych.
- Agenci dostają załączniki wiadomości, która ich uruchomiła: tekst w poleceniu, obrazy jako obrazy
  (Hive5 Core), pozostałe pliki w workspace (`.hive/attachments/<przebieg>/`); urządzenia pobierają
  je przez podpisane linki.

## Wyszukiwanie semantyczne w wiedzy

Wiedza ma wyszukiwanie **hybrydowe**: pełnotekstowe (Postgres) + wektorowe (lokalny model
`Xenova/multilingual-e5-small`, pgvector), łączone metodą RRF. Znajduje dokumenty i wspomnienia
„po znaczeniu", także bez wspólnych słów. Używają go UI, narzędzia agentów (`search_knowledge`,
`recall`) i serwer MCP.

- Model (~120 MB) pobiera się przy pierwszym starcie do `<HIVE_DATA_DIR>/models` (kontener potrzebuje
  wyjścia HTTPS) i działa w osobnym wątku (~200–300 MB RAM). `HIVE_EMBEDDINGS=off` wyłącza go dla
  całego serwera — wtedy (oraz gdy model się ładuje) wyszukiwanie wraca do pełnotekstowego.
- **Ustawienia → Wiedza**: stan modelu i indeksu (postęp), administrator włącza/wyłącza wyszukiwanie
  semantyczne dla organizacji i może **przebudować indeks**.
- W wyszukiwarce dokumentów: tryb domyślny / hybrydowe / słowa kluczowe / znaczeniowe; trafienia
  mają znaczniki „słowa" / „znaczenie" i trafność.

### Co jest indeksowane (i co nie)

| źródło | w Wiedzy? |
|---|---|
| dokumenty, zasady, pamięć | tak — słowa kluczowe + znaczenie |
| kod repozytorium projektu | **tylko po włączeniu** w **Wiedza → Kod** (administrator, per projekt) — samo podłączenie repozytorium w Ustawienia → Projekty niczego nie indeksuje |
| wiadomości i załączniki czatu | nie — mają osobne wyszukiwanie w czacie; „Zapisz do wiedzy" robi z rozmowy dokument |
| lokalne kopie repo na urządzeniach (hive5-core) | nie — indeksowana jest gałąź pobrana przez serwer |

## Indeksowanie kodu (Wiedza → Kod)

Repozytorium podłączone do projektu (`githubRepo`, `repoUrl`, `repoPath` albo mapowanie w
Integracje → GitHub — tak samo jak dla agentów) może być przeszukiwane w Wiedzy. Administrator włącza
to **osobno dla każdego projektu**; zaindeksowany kod widzą wszyscy członkowie i agenci organizacji
(jak dokumenty projektów), także osoby bez dostępu do repozytorium na GitHubie.

- Serwer pobiera **tylko ostatni commit** gałęzi (`defaultBranch` projektu albo domyślna gałąź repo)
  do płytkiej, gołej kopii `<HIVE_DATA_DIR>/code-index/<projekt>.git` (prywatne repo GitHub: token z
  Integracje → GitHub, tylko w zmiennych środowiskowych gita). `repoPath` jest czytany w miejscu.
  Nic nie jest checkoutowane — pliki czytane są z drzewa commita (`ls-tree` / `cat-file`), więc to, co
  wyklucza `.gitignore`, nigdy tu nie trafia.
- Pomijane: zależności i build (`node_modules`, `vendor`, `dist`, `target`, …), pliki lock, `*.min.js`,
  mapy, pliki binarne / nie-UTF-8, zminifikowane, nieobsługiwane rozszerzenia (obrazy itd.) i większe
  niż limit. UI pokazuje, ile plików i dlaczego pominięto.
- Pliki są dzielone na fragmenty na granicach deklaracji (funkcje, klasy, metody dużych klas,
  nagłówki markdown; komentarze i dekoratory zostają z deklaracją), z zakresem linii i symbolem.
  Wyszukiwanie: pełnotekstowe (identyfikatory także po częściach camelCase/snake_case, ścieżki) +
  znaczeniowe tym samym lokalnym modelem co dokumenty (gdy włączone) — fuzja RRF.
- Aktualizacja: co `HIVE_CODE_INDEX_INTERVAL_MIN` (domyślnie 15) serwer porównuje head gałęzi
  (`ls-remote`) z zaindeksowanym commitem; także po scaleniu PR (zdarzenie integracji GitHub) i
  przyciskiem „Synchronizuj". Re-indeksowanie jest **przyrostowe** (po SHA blobów) — niezmienione pliki
  i ich wektory zostają. Wyłączenie usuwa kod z indeksu i kopię repozytorium.
- Agenci: narzędzia `search_code` / `read_code` (także w serwerze MCP). `read_code` czyta tylko pliki,
  które są w indeksie, w wersji zaindeksowanego commita.

Zasoby (pomiar na repozytorium Hive5: ~950 plików / 6,5 MB tekstu, MacBook Air M-series):
synchronizacja + podział na fragmenty ~3 s (5,3 tys. fragmentów, płytka kopia ≈ rozmiar repo bez historii);
wektory liczone w tle po dokumentach i pamięci, ~8–10 fragmentów/s na 2 wątkach (`HIVE_EMBEDDING_THREADS`)
— ok. 10 min dla takiego repo, potem tylko zmienione pliki. W Postgresie: ~1,5 KB wektora + tekst
fragmentu na fragment (~45 MB dla przykładu powyżej, z indeksami HNSW i GIN).

| zmienna | domyślnie | |
|---|---|---|
| `HIVE_CODE_INDEX` | `on` | `off` wyłącza indeksowanie kodu na całym serwerze |
| `HIVE_CODE_INDEX_MAX_FILE_KB` | `256` | większe pliki są pomijane |
| `HIVE_CODE_INDEX_MAX_FILES` | `5000` | plików na repozytorium |
| `HIVE_CODE_INDEX_MAX_TOTAL_MB` | `40` | tekstu na repozytorium |
| `HIVE_CODE_INDEX_INTERVAL_MIN` | `15` | sprawdzanie nowych commitów (`0` = tylko na żądanie / po scaleniu PR) |

## A2A — agenci innych systemów

Hive5 mówi protokołem **Agent2Agent** (A2A v1.0, zgodnie wstecz z v0.3) w obie strony —
**Ustawienia → Agenci A2A**:

- **Publikowanie agentów Hive5**: przełącznik przy agencie publikuje go pod
  `/a2a/<organizacja>/<agent>` (karta: `…/.well-known/agent-card.json`). Klient uwierzytelnia się
  osobistym tokenem API członka organizacji (Ustawienia → Tokeny API); agent działa w imieniu
  właściciela tokenu, a kolejne wiadomości w tym samym `contextId` kontynuują rozmowę.
- **Zdalni agenci**: administrator dodaje agenta po adresie karty (bez uwierzytelnienia, token
  Bearer albo klucz API w nagłówku — sekrety szyfrowane). Potem:
  - w czacie: `@<slug>` (podpowiadany w autouzupełnianiu) — odpowiedź pojawia się w wątku, dalsze
    wiadomości w wątku kontynuują rozmowę;
  - w workflow: krok **Agent** → wybór z grupy „Zdalni agenci (A2A)"; wynik trafia do wyjścia kroku,
    a prośba o dodatkowe informacje (`input-required`) — do „Sprawdź ręcznie";
  - agenci Hive5 mogą delegować zadania narzędziami `list_remote_agents` / `delegate_to_remote_agent`.
- Okno **Testuj** wysyła wiadomość i pokazuje odpowiedź oraz ostatnie zadania (z anulowaniem).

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
workflow *Feature delivery* (krok agenta bez konta Claude czeka jako `blocked` z
`payerBlocked: no_account`, D9 → uzupełnienie ręczne → bramka akceptacji → zatwierdzenie), dokument wiedzy (wyszukiwanie + `/mcp`), automatyzację,
**załączniki** (upload, uprawnienia, podpisany link, wyszukiwanie po treści), **wyszukiwanie
semantyczne** (dokument znaleziony po znaczeniu albo poprawny powrót do pełnotekstowego), **A2A**
(fałszywy agent v0.3 uruchamiany przez skrypt: test, wzmianka w czacie, publikacja karty agenta
Hive5) i **runner urządzenia** (`hive5-core pair` + `hive5-core runner`, tura agenta i akceptacja
narzędzia na urządzeniu). Część **v3** sprawdza: przypomnienie (utworzenie → wywołanie i
powiadomienie), archiwizację kanału tymczasowego po TTL (z przesunięciem czasu w bazie instancji
testowej), obserwowanie wątku z „Wyślij też na kanał”, odmowę „Kto może mnie wołać”, `!stop`,
kartę reguł bramki (zablokowana, dopóki wymagania nie są spełnione; opinia agenta się nie liczy),
kanał z szablonu „Incydent” z dokumentem, konflikt zapisu dokumentu (409) i pozycje Skrzynki.
Część **nadzoru agentów** sprawdza przez API reguły zgód, reguły zatrzymania, poziomy autonomii,
„Najpierw plan” i prośby o decyzję (token decyzji), a z fałszywym CLI na urządzeniu także prawdziwe
wywołania narzędzi: regułę „Zawsze pozwalaj” z akceptacji, poziom Auto, regułę zatrzymania, która
czeka na człowieka nawet przy Full, i przebieg „Najpierw plan” tylko do odczytu. Części, których nie
da się uruchomić na danym serwerze, są wypisywane jako pominięte (`N ok, M skipped, K failed`).
Bez `HIVE_A2A_ALLOWED_PRIVATE_HOSTS=127.0.0.1` na serwerze testowym testy zdalnego agenta A2A są
pomijane z tą podpowiedzią.

```bash
# serwer z ALLOW_DEV_LOGIN=1 na ŚWIEŻEJ bazie (pierwszy użytkownik skryptu musi być właścicielem)
HIVE_URL=http://127.0.0.1:3560 npm run smoke
npm run smoke -- --screenshots /tmp/hive-shots    # + zrzuty UI (Playwright, systemowy Chrome; jasny/ciemny, desktop/telefon)
# runner urządzenia z prawdziwym Claude Code (lokalne logowanie, 2 krótkie tury):
SMOKE_CLAUDE=$(which claude) HIVE_URL=http://127.0.0.1:3571 npm run smoke
# v3: szybkie przypomnienia i sprzątanie kanałów na instancji testowej + przesunięcie czasu TTL
#   (serwer: HIVE_CHAT_REMINDER_TICK_MS=1000 HIVE_CHAT_TTL_SWEEP_MS=1000)
SMOKE_DATABASE_URL=postgres://…/baza_instancji_testowej HIVE_URL=http://127.0.0.1:3571 npm run smoke
```

`SMOKE_DATABASE_URL` musi wskazywać bazę **instancji testowej** (nigdy produkcyjnej) — bez niej
test archiwizacji kanału tymczasowego jest pomijany.

Runner urządzenia używa binarki `crates/hive5-core/target/{release,debug}/hive5-core`
(`SMOKE_HIVE5_CORE_BIN`; bez niej ta część jest pomijana) i domyślnie fałszywego CLI Claude
(`crates/hive5-core/tests/fake_claude.py`). `SMOKE_A2A=0` / `SMOKE_DEVICE=0` wyłączają części.

## Pulpit

Strona startowa (pierwsza pozycja nawigacji, także na telefonie): **„Wymaga Twojej decyzji"**
(bramki workflow, zgody narzędzi dla agentów, prośby o wykonanie, zadania z workflow, wzmianki i DM
bez odpowiedzi — z „Zatwierdź/Odrzuć/Przyjmij/Otwórz" wprost z pulpitu), **liczniki** (błędy Sentry
z trendem 7 dni, zadania moje/zespołu per status, PR-y i zadania czekające na review, workflow w
toku/zablokowane/nieudane, agenci pracujący teraz, automatyzacje z błędami, urządzenia online),
**moje limity Claude** ze skrótem do „Limitów zespołu" i **ostatnia aktywność**. Aktualizuje się na
żywo (WebSocket); widżety można włączać/wyłączać i zmieniać ich kolejność („Dostosuj pulpit" w prawym panelu, ⌥⌘\\), filtr
projektu jest zapamiętywany.

## Nowości v3

Pomysły z an Apache-2.0 project (Apache-2.0), PLAN §15.1. Skrzynka i Dokument kanału są funkcjami w podglądzie
(Ustawienia → Eksperymentalne; organizacja może je wyłączyć), reszta działa od razu.

- **⌘K / Ctrl+K** — przełącznik: kanały, DM, agenci, zadania, workflow, dokumenty wiedzy, strony
  i polecenia modułów (np. „Nowy kanał z szablonu”, „Przypomnienia”). Wyszukiwanie ignoruje polskie
  znaki („lodz” znajdzie „Łódź”). **⇧⌘K** nowa wiadomość, **Alt+↑/↓** poprzedni/następny
  nieprzeczytany kanał, **Esc** oznacza rozmowę jako przeczytaną, **⌘/** lista skrótów.
- **„Przypomnij mi później”** w menu wiadomości (20 min, 1 h, 3 h, jutro 9:00, przyszły tydzień,
  własna data) i jako notatka; strona *Czat → Przypomnienia*, powiadomienie o czasie, widżet na
  pulpicie i zakładka w Skrzynce. Przypomnienia widzi tylko właściciel.
- **Kanały tymczasowe** — TTL bezczynności (Incydent: 7 dni); licznik „Archiwizacja za …” z
  przyciskiem „Przedłuż”, po czasie kanał jest archiwizowany (tylko do odczytu, zostaje w
  wyszukiwarce), przywrócić może właściciel albo administrator.
- **Ciche powiadomienia** — domyślnie tylko wzmianki, DM, obserwowane wątki i kanały ustawione na
  „Wszystkie wiadomości”; dzwonek w nagłówku kanału, obserwowanie/wyciszanie wątku, „Wyślij też na
  kanał”, karta „Kanały” w *Ustawienia → Powiadomienia*. Natywne powiadomienia są wstrzymane, gdy
  pracujesz w Hive5 na innym urządzeniu.
- **Bezpieczniki agentów** — „Kto może mnie wołać” (właściciel / lista osób / członkowie kanału /
  nikt), komendy właściciela `!stop`, `!reset`, `!off` (`!on`), zapis przyczyny każdego
  uruchomienia; przebiegi z webhooka, zdarzenia albo od innej osoby nie mają uprawnień właściciela
  (bez jego prywatnej pamięci, piszą tylko w swojej rozmowie i na kanałach publicznych, także w
  dokumencie kanału). Hooki pilnujące: powrót do pracy przy niedokończonych TODO, „reply guard”,
  ponowne wstrzyknięcie zadania po kompaktowaniu.
- **Karta reguł bramki** — wymagania z organizacji, projektu i workflow (min. akceptacji, role,
  osoby, kryteria, artefakty, checki CI, niezależne review) ze stanem i źródłem; bramka czeka, aż
  karta będzie zielona. Akceptacja agenta (narzędzie `workflow_gate_decide` albo zapis opinii przez
  właściciela) to tylko opinia — nigdy nie zastępuje człowieka. Karta jest też na stronie zadania.
- **Szablony kanałów** (rodzaj marketplace `channel-template`): Incydent, Nowa funkcja, Sprint,
  Projekt. „Nowy kanał z szablonu” (menu „+” przy Kanałach, ⌘K) tworzy kanał z dokumentem,
  agentami, przypiętymi workflow i TTL.
- **Dokument kanału** — jeden markdown na kanał (panel obok rozmowy), historia z przywracaniem,
  wykrywanie konfliktu (`expectedRevision`), publikacja do wiedzy. Agenci i zewnętrzne narzędzia
  przez MCP edytują go narzędziami `canvas_get`, `canvas_set`, `canvas_append`.
- **Koszt i tokeny per tura** — karta „Zużycie i koszt” agenta, tabela tur przebiegu, widżet
  „Koszt agentów” na pulpicie.
- **Skrzynka** — zakładka pulpitu (Wszystko, Wzmianki, Wątki, Wymaga decyzji, Aktywność agentów,
  Przypomnienia, Szkice, Projekt) z odpowiedzią w panelu szczegółów i skrótami j/k/r/e/u/o.
- **Czytelny przebieg pracy agenta** — wiersze „czynność · obiekt · wynik”, zwinięte odczyty,
  wyróżnione błędy, przełącznik „Surowy log”.

Nowe zmienne środowiskowe (wszystkie opcjonalne, z bezpiecznymi wartościami domyślnymi):
`HIVE_CHAT_REMINDER_TICK_MS` (20000), `HIVE_CHAT_TTL_SWEEP_MS` (600000),
`HIVE_WORKFLOW_GATE_POLL_MS` (60000, 0 wyłącza odświeżanie checków CI).

Znane ograniczenia v3:
- Interwencje hooków w przebiegach Hive5 Core i na urządzeniach działają (hooki CLI przez
  `hive5-core hook`), ale nie pojawiają się jeszcze jako wiersze aktywności — widać je tylko w
  przebiegach Agent SDK. Urządzenia potrzebują nowej binarki hive5-core (starsze ignorują hooki).
- Koszt z CLI Claude zapisujemy jako przyrost wartości skumulowanej; jeśli CLI raportuje koszt per
  tura, kolejne tury wieloturowych przebiegów Hive5 Core będą zaniżone (przebiegi SDK są dokładne).
- „Szkice” w Skrzynce obejmują tylko odpowiedzi pisane w panelu Skrzynki (zwykły kompozytor czatu
  nie zapisuje szkiców na serwerze).
- Niezależne review na bramkach jest domyślnie wyłączone (włącza je organizacja, projekt albo węzeł),
  żeby nie blokować jednoosobowych organizacji.
- Wyszukiwanie zadań w ⌘K pyta projekty po kolei (bieżący albo do 8 projektów) — brak jeszcze
  wyszukiwania zadań w całej organizacji jednym zapytaniem.

## Limity zespołu i zlecanie wykonania

Ustawienia → **Limity zespołu**: komu pokazujesz swoje limity Claude (nikomu / wybranym / całej
organizacji), czy przyjmujesz zlecenia, gdzie je domyślnie wykonujesz oraz **„Automatycznie
przyjmuj zlecenia od…"** (wybrane osoby, gdy masz co najmniej X% wolnego okna 5 h, z limitem tur).
Strona **/team** pokazuje osoby, które udostępniają Ci limity (okna 5 h / 7 dni, reset, urządzenia
online, czy przyjmują zlecenia), prośby do Ciebie i Twoje zlecenia.

**„Zleć wykonanie…"** jest przy zadaniu, przebiegu agenta (np. gdy nie ruszył przez wyczerpany
limit — Hive5 sam to proponuje), kroku workflow i rozmowie z agentem: wybierasz osobę (sugestia: ta
z największym wolnym limitem), szacowany zakres i limity tur/czasu. Wykonawca dostaje powiadomienie
i DM, przyjmuje (wybierając serwer lub urządzenie) albo odrzuca. Praca wykonuje się na **jego**
koncie Claude (przebieg ma `executorUserId`), wynik wraca do zlecającego; wykonawca widzi przebieg,
decyduje o zgodach narzędzi i może go przerwać. Kto, komu, kiedy i ile zużyto — w dzienniku audytu.

## CI

`.github/workflows/ci.yml`: lint i format:check, typecheck, build UI, `npm test` (Postgres z pgvector), test zgodności
z binarką hive5-core, `cargo test` + clippy, testy izolacji uid z daemonem jako root oraz Hive5 Core na
Windows. Lokalnie: `scripts/core-root-test.sh` i `scripts/core-windows-check.sh` (w kontenerze).
