# Propozycja: model projektu — projekt, tablice zespołów, wiele repozytoriów

Status: przyjęta przez właściciela 2026-11-29 jako D36 (wariant A)

> **Status:** propozycja do decyzji właściciela (PLQ-449). Nic tu nie jest jeszcze decyzją — po
> wyborze wariantu powstanie wpis `Dn` w `docs/decisions.md` i osobne zadania wdrożeniowe.
> Dokument jest po polsku, bo jest dla właściciela; nazwy tabel, plików i pól są w oryginale.

## 1. Problem

Słowa właściciela: „w zadaniach też jest wybór projektu. W sumie to do zastanowienia się jak to
najlepiej rozwiązać i co ma być projektem. Będą przypadki, że 1 projekt to jest 1 repozytorium, ale
mam też tak, że mam duży projekt, w którym jest dużo boardów, każdy zespół ma swój board, i w ramach
jednego projektu mamy też więcej repozytoriów, bo mamy architekturę mikroserwisów.”

Dwa realne przypadki, które model musi obsłużyć bez udawania:

1. **Mały projekt** — jeden produkt, jedno repozytorium, jedna tablica. Dziś działa.
2. **Duży projekt (mikroserwisy)** — jeden produkt, kilka zespołów, **każdy zespół ma swoją
   tablicę**, a w projekcie jest **wiele repozytoriów** (np. `gateway`, `payments`, `orders`,
   `web`). Dziś tego nie da się wyrazić: projekt = dokładnie jedno repozytorium i dokładnie jedna
   tablica.

Do tego dochodzi kwestia UI: kontekst (organizacja / projekt) wybiera się w górnym pasku, a kilka
ekranów (Pulpit, kompozytor „Zapytaj agenta”, Zadania) powtarza własny wybór projektu. Duplikaty
usuwają inne zadania — ten dokument mówi, **co** górny pasek powinien wybierać po zmianie modelu.

## 2. Jak „projekt” działa dziś (inwentaryzacja)

### 2.1 Dane

| miejsce | co trzyma | krotność dziś |
|---|---|---|
| `projects` (core, `001_core_init.sql`) | `name`, `slug`, `description`, `settings jsonb`, `archived_at` | org → N projektów |
| `projects.settings` (`ProjectSettings`, `packages/contracts/src/domain.ts`) | `githubRepo`, `defaultBranch`, `linearTeamId`, `linearProjectId`, `sentryProject`; nieopisane w typie, ale czytane: `repoPath`, `repoUrl` | **1 repozytorium, 1 zespół Linear, 1 projekt Linear, 1 projekt Sentry** na projekt |
| `task_columns`, `task_counters`, `tasks` (tasks, `400_tasks_init.sql`) | kolumny kanbanu, licznik numerów, zadania; indeks `tasks_board_idx (project_id, status, position)` | **1 tablica = 1 projekt** (kolumny i numeracja per projekt) |
| `chat_channels.project_id` | kanał może należeć do projektu (`ON DELETE SET NULL`) | kanał → 0..1 projekt |
| `workflows.project_id`, `workflow_runs.project_id`, `workflow_gate_rules.project_id` | workflow i reguły bramek per org / projekt | 0..1 projekt |
| `automations.project_id` | automatyzacja przypięta do projektu | 0..1 projekt |
| `agent_permission_rules.project_id` (D25) | „Zawsze pozwalaj” dla agenta w projekcie albo dla wszystkich agentów projektu | zakres = projekt |
| `agent_stop_rules.project_id` (D33) | własne reguły zatrzymania org / projekt | zakres = projekt |
| `agent_autonomy_levels.scope = 'project'` (D32) | kaskada org → **projekt** → agent → kanał → automatyzacja → run | zakres = projekt |
| `agent_result_reviews.project_id` (D28) | przegląd wersji wyniku w worktree zadania | 0..1 projekt |
| `knowledge_docs.scope_kind = 'project'`, `knowledge_project_settings` | dokumenty i zasady projektu, wyłączone zasady org | zakres = projekt |
| `knowledge_code_repos` (`702_knowledge_code.sql`) | indeks kodu — **klucz główny = `project_id`** | **1 indeksowane repo na projekt** |
| `UserSettings.currentProjectId`, `UserSettings.dashboard.projectId` | bieżący projekt w górnym pasku; osobny filtr projektu Pulpitu | per osoba |
| Hive5 Core `runner.json` → `projects: { <projectId>: "/abs/repo" }` (`docs/HIVE5-CORE.md` §run.start) | mapowanie projekt → lokalna ścieżka na urządzeniu | **1 ścieżka na projekt** |
| Integracje → GitHub → „Repozytoria projektów” (`settings.repos[] {projectId, repo}`) | jawne mapowanie projekt → repo GitHub; wygrywa z `githubRepo` | 1 repo na projekt |
| Linear (`plugins/linear`, `tasks/linear-bridge.ts`) | `projectMapping` „Linear projekt/zespół => slug Hive5”, potem `linearProjectId`, potem `linearTeamId`, potem „jedyny projekt w org” | wiele issue → 1 projekt, bez pojęcia tablicy |

Uwaga: projekty **nie mają członków**. Odbiorcy zdarzeń `{ project }` to wszyscy członkowie
organizacji (`docs/ARCHITECTURE.md`, audience).

### 2.2 Wykonanie agentów (repozytorium i worktree)

- `apps/server/src/modules/agents/workspace.ts`: `repoSource(project)` wybiera **jedno** źródło:
  `repoPath` → `repoUrl` → `githubRepo` → repo z Integracje → GitHub. Repo bazowe jest klonowane do
  `<HIVE_DATA_DIR>/repos/<projectId>`, worktree zadania to `workspaces/<taskId>` na gałęzi
  `hive/task-<n>`.
- `runner.ts`: worktree powstaje tylko dla runu z `context.taskId` (zadanie → `task.projectId` →
  repo projektu). Bez zadania agent pracuje w katalogu scratch.
- Run na urządzeniu: `RunnerJob.project {id, name, slug, githubRepo, defaultBranch}`; daemon szuka
  `projects[job.project.id]`, inaczej `run.rejected {no_project_mapping}`.
- Prompt systemowy (`agents/prompt.ts`): „Projekt: **X** (repozytorium owner/repo)” — jedno repo.
- Zasięg wiedzy agenta (`agents.knowledgeScope`): org albo jeden projekt.
- Webhooki GitHub/Sentry mapują `repo` / `sentryProject` z payloadu na projekt
  (`automations/integrations.ts`, `CORE_PROJECT_KEYS`).

### 2.3 UI

- **Górny pasek / panel boczny** (`apps/web/src/app/Sidebar.tsx`): przełącznik organizacji i
  projektu z opcją „Wszystkie projekty”; to samo w palecie poleceń (`palette-data.ts`). Zapis do
  `UserSettings.currentProjectId` przez `useSession().setProject`.
- **Ekrany z własnym wyborem projektu** — dwa rodzaje, które warto rozróżnić:
  - *filtr widoku* (powtarza kontekst — do usunięcia): Pulpit (`DashboardPage.tsx`, osobne
    `dashboard.projectId`), kompozytor „Zapytaj agenta” (`AskAgentWidget.tsx`), nagłówek Zadań
    (`TasksPage.tsx` — select, który i tak woła `setProject`), lista projektów w panelu Zadań
    (`tasks/Sidebar.tsx`), Skrzynka (`InboxView`, filtr „projekt”);
  - *przypisanie encji* (słusznie osobne pole, wypełniane z kontekstu): nowy kanał / ustawienia
    kanału, „Utwórz zadanie z wiadomości”, „Zapisz w wiedzy”, nowy workflow i start przebiegu,
    reguły bramek, edytor automatyzacji, zasięg wiedzy agenta, reguły zgód / zatrzymania /
    autonomia, mapowanie ścieżek na urządzeniu (`runners/ThisDevice.tsx`).
- **Edycja projektu** (`EditProjectDialog.tsx`): jedno pole „Repozytorium GitHub”, gałąź, ID zespołu
  i projektu Linear, projekt Sentry.

**Wniosek:** „projekt” jest dziś jednocześnie (a) jednostką produktu/uprawnień, (b) tablicą
kanbanu i (c) repozytorium. W przypadku 1 te trzy rzeczy się pokrywają; w przypadku 2 trzeba je
rozdzielić.

## 3. Warianty

### Wariant A — Projekt → Tablice (zespoły) → Repozytoria (jedna hierarchia)

Projekt zostaje jednostką produktu. Dostaje dwie nowe kolekcje:

- **Tablice** (`task_boards`): projekt ma ≥ 1 tablicę; każda ma własne kolumny, opcjonalny
  zespół (osoby), opcjonalne powiązanie z zespołem Linear i **domyślne repozytoria**.
- **Repozytoria projektu** (`project_repos`): projekt ma 0..N repo; każde ma nazwę krótką
  (`payments`), źródło (GitHub / URL / ścieżka), gałąź domyślną, **rolę** (`service`, `frontend`,
  `library`, `infra`, `docs`…) i opis „za co odpowiada” (używany przy wyborze repo przez agenta).

Zadanie należy do projektu **i** jednej tablicy, i opcjonalnie wskazuje repo (jedno w v1, kilka
później).

```mermaid
graph TD
  Org[Organizacja] --> P1[Projekt „Sklep” – mały]
  Org --> P2[Projekt „Platforma” – mikroserwisy]
  P1 --> B1[Tablica „Główna”]
  P1 --> R1[(repo: sklep)]
  B1 -. domyślne repo .-> R1
  P2 --> BA[Tablica „Zespół Płatności”]
  P2 --> BB[Tablica „Zespół Zamówień”]
  P2 --> BC[Tablica „Frontend”]
  P2 --> RA[(payments · service)]
  P2 --> RB[(orders · service)]
  P2 --> RC[(gateway · service)]
  P2 --> RD[(web · frontend)]
  BA -. domyślne .-> RA
  BB -. domyślne .-> RB
  BB -. domyślne .-> RC
  BC -. domyślne .-> RD
  T[Zadanie PLAT-42] --> BB
  T -. repo .-> RB
```

ASCII (to samo):

```
Organizacja
├── Projekt „Sklep”            (mały: 1 tablica, 1 repo — UI nie pokazuje hierarchii)
│   ├── Tablica „Główna”  ──► domyślne repo: sklep
│   └── Repo: sklep
└── Projekt „Platforma”        (duży)
    ├── Tablice: „Płatności” ──► payments
    │            „Zamówienia” ──► orders, gateway
    │            „Frontend”   ──► web
    ├── Repo: payments, orders, gateway (service) · web (frontend) · shared-libs (library)
    └── Zasady, reguły zgód, autonomia, stop-reguły, wiedza, Linear  — na poziomie projektu
```

- **Przypadek 1 (mały):** projekt ma jedną tablicę „Główna” i jedno repo — tworzone automatycznie.
  Selektor tablic i lista repo nie pokazują się, dopóki jest ich po jednym; dzisiejsze UX bez zmian.
- **Przypadek 2 (duży):** jeden projekt „Platforma”, tablica na zespół, wszystkie repozytoria w
  jednym miejscu; wiedza, zasady i reguły wspólne dla całej platformy.
- **Plusy:** odpowiada temu, jak właściciel opisuje rzeczywistość; jeden poziom zakresu dla
  reguł/autonomii/wiedzy (projekt) — bez nowych kaskad; zadania przekrojowe (zmiana w `orders` i
  `gateway`) mieszczą się w jednym projekcie; mapowanie na Linear naturalne (zespół Linear ↔
  tablica); dane z dziś migrują 1:1 (projekt → projekt + 1 tablica + 0..1 repo).
- **Minusy:** największy zakres prac (tasks, agents/workspace, knowledge/code, automations,
  runner protocol, UI); trzeba rozwiązać wybór repo przez agenta (§5); kolumny przechodzą z
  projektu na tablicę.

### Wariant B — Projekt = repozytorium, nad nim „Program” (grupa projektów)

Zostawiamy „1 projekt = 1 repo = 1 tablica” i dodajemy poziom wyżej: **Program** (albo „Przestrzeń”),
który grupuje projekty. Duży projekt to program z N projektami (po jednym na mikroserwis).

- **Przypadek 1:** bez zmian (program opcjonalny).
- **Przypadek 2:** program „Platforma” z projektami `payments`, `orders`, `gateway`, `web`.
  **Tablice zespołów nie pasują**: zespół „Zamówienia” pracuje w `orders` i `gateway`, więc jego
  tablica musiałaby być widokiem łączącym dwa projekty (dwa zestawy kolumn, dwie numeracje), albo
  trzeba tworzyć sztuczne projekty „tablica bez repo”.
- **Plusy:** najmniej zmian w agentach (repo dalej wynika z projektu, worktree bez zmian); proste
  przenoszenie dzisiejszych danych.
- **Minusy:** model „repo = projekt” zostaje, a to właśnie on nie pasuje do zespołów; zasady,
  reguły zgód, autonomia, stop-reguły, wiedza i Linear trzeba by dublować w każdym projekcie albo
  dodać nowy poziom kaskady „program” (zmiana D25/D32/D33); zadanie przekrojowe nie ma domu;
  górny pasek musi wybierać program **albo** projekt.

### Wariant C — Płaski projekt + obszary/etykiety

Projekt dostaje listę repozytoriów i listę **obszarów** (tagów, np. „Płatności”, „Zamówienia”);
tablica zostaje jedna, a „tablica zespołu” to zapisany filtr (obszar / zespół) na wspólnej tablicy.

- **Przypadek 1:** bez zmian.
- **Przypadek 2:** jeden projekt, jedna tablica z filtrami „Płatności / Zamówienia / Frontend”;
  obszar może wskazywać domyślne repo.
- **Plusy:** najtańszy; brak nowej encji „tablica”; numeracja i kolumny bez zmian.
- **Minusy:** zespoły mają **wspólne kolumny** (zespół nie ustawi własnego procesu, np. „QA” tylko
  u siebie); filtr to nie własność — łatwo o zadanie bez obszaru albo z dwoma; synchronizacja z
  kilkoma zespołami Linear, z których każdy ma własne stany, robi się nieczytelna; trudno potem
  przejść do prawdziwych tablic bez drugiej migracji.

### Porównanie

| kryterium | A: hierarchia | B: program nad repo | C: obszary |
|---|---|---|---|
| przypadek 1 bez zmian w UX | tak (ukryta hierarchia) | tak | tak |
| tablica na zespół z własnymi kolumnami | **tak** | częściowo (widok łączony) | nie (wspólne kolumny) |
| wiele repo w projekcie | **tak** | nie (repo = projekt) | tak |
| zadanie przekrojowe (2 repo) | tak (v2: kilka repo) | nie ma domu | tak |
| zasady / reguły / autonomia bez nowego poziomu | **tak** | nie (poziom „program”) | tak |
| mapowanie na Linear (zespoły) | naturalne | średnie | słabe |
| koszt wdrożenia | duży, ale etapowalny | średni | mały |
| migracja danych | 1:1 | 1:1 | 1:1 |

## 4. Co wybiera górny pasek i co z selektorami na ekranach

Rekomendacja (dla wariantu A; dla B/C analogicznie):

- **Górny pasek wybiera tylko organizację i projekt** (plus „Wszystkie projekty”). Tablica nie
  trafia do górnego paska: to wybór lokalny ekranu Zadania, a w małym projekcie w ogóle go nie ma.
  Zbyt wiele poziomów w pasku utrudnia przełączanie, a reszta aplikacji (czat, wiedza, agenci,
  reguły) nie dzieli się na tablice.
- **Zadania:** nagłówek pokazuje przełącznik **tablic** bieżącego projektu (zakładki, gdy ≤ 4,
  inaczej select) z opcją „Wszystkie tablice” (widok łączny / lista) i pamięta ostatnią tablicę per
  osoba i projekt (`UserSettings.tasks.lastBoard[projectId]`). Select projektu w nagłówku i lista
  projektów w panelu Zadań znikają (już robią to inne zadania).
- **Pulpit, „Zapytaj agenta”, Skrzynka:** filtrują po projekcie z górnego paska; własnego selecta
  nie mają. Opcjonalnie w przyszłości filtr „Moje tablice” na Pulpicie (zadania z tablic, w których
  jestem w zespole) — to filtr treści, nie drugi kontekst.
- **Formularze przypisania** (nowy kanał, zadanie z wiadomości, workflow, automatyzacja, reguły,
  zasięg wiedzy) **zostają**, ale startują z wartością z górnego paska. W zadaniu z wiadomości
  dochodzi pole „Tablica” (domyślnie: tablica przypisana do kanału → ostatnia tablica → pierwsza).
- `UserSettings.dashboard.projectId` staje się zbędne (migracja ustawień: ignorować / usunąć).

## 5. Wybór repozytorium przez agenta (repo routing)

Kiedy projekt ma kilka repozytoriów, run musi wiedzieć, w którym repo zrobić worktree. Zasada:
**nigdy nie zgadywać po cichu**; kolejność rozstrzygania:

1. **Jawnie w runie** — `context.repoId` (np. „Zleć zadanie” z wybranym repo, komenda w czacie,
   krok workflow z polem „repozytorium”).
2. **Repo zadania** — `tasks.repo_id` (ustawione przez osobę albo przy imporcie z Linear po
   etykiecie / komponencie).
3. **Domyślne repo tablicy** — gdy tablica ma dokładnie jedno.
4. **Jedyne repo projektu** — przypadek 1.
5. **Niejednoznaczne** — run nie startuje w ciemno. Dwie opcje do decyzji właściciela:
   - (a) start w katalogu scratch, read-only wobec repo, i agent prosi o wybór przez
     `request_decision` (D30) z listą kandydatów (domyślne repo tablicy, repo z opisem pasującym do
     treści) — osoba wybiera, run tworzy worktree i jedzie dalej;
   - (b) UI wymaga wyboru repo przed startem („Zleć zadanie” pokazuje pole, gdy kandydatów > 1).
   Rekomendacja: (b) w UI, (a) dla startów bez UI (automatyzacje, kanał, agent ↔ agent).

Dodatkowo agent dostaje w prompcie **mapę repozytoriów projektu** (nazwa, rola, opis „za co
odpowiada”, gałąź) i — tylko do odczytu — może przeszukać indeks kodu wszystkich repo projektu
(`search_code` z parametrem `repo`), żeby uzasadnić propozycję. Mapa to dane, nie uprawnienie.

**Zadania przekrojowe** (zmiana w kilku repo): v1 — jedno repo na zadanie, a zmianę przekrojową
dzielimy na podzadania (po jednym na repo, w tej samej lub różnych tablicach). v2 — zadanie z kilkoma
repo dostaje katalog `workspaces/<taskId>/<repoSlug>/` z worktree w każdym, osobny przegląd wersji
(D28) i osobny PR na repo. v2 tylko jeśli właściciel tego potrzebuje.

**Urządzenia:** mapowanie w Hive5 Core zmienia się z `projects: {projectId: path}` na
`repos: {repoId: path}` (z fallbackiem: stary klucz projektu = jego jedyne/pierwsze repo, aż do
wygaszenia). Wymaga zmiany protokołu w trzech miejscach naraz (`AGENTS.md` §3) i nowej capability.

## 6. Gdzie wiszą zakresy

| zakres | dziś | w wariancie A |
|---|---|---|
| zasady / wiedza projektu (`knowledge_docs`, `knowledge_project_settings`) | projekt | **projekt** (bez zmian); opcjonalnie dokument przypięty do repo (`repo_id`) jako podpowiedź kontekstu |
| „Zawsze pozwalaj” (D25) | agent w projekcie / wszyscy agenci projektu | **projekt** (bez zmian); reguły plików (`dir/**`) liczone względem worktree, więc w praktyce dotyczą repo, w którym powstały — warto zapisać `repo_id` reguły plikowej, żeby `src/**` z `web` nie działało w `payments` |
| autonomia (D32) | org → projekt → agent → kanał → automatyzacja → run | **bez nowego poziomu** w v1; ewentualny poziom „repo” dopiero, gdy właściciel zobaczy potrzebę (np. Auto w `web`, Ask w `payments`) |
| reguły zatrzymania (D33) | org / projekt | **projekt** (bez zmian) |
| reguły bramek workflow | org / projekt / workflow | projekt (bez zmian) |
| indeks kodu | 1 repo na projekt (PK `project_id`) | **per repo** (`knowledge_code_repos` z kluczem `repo_id`), opt-in per repo |
| Linear | org-wide wtyczka; mapowanie issue → projekt | **zespół Linear → tablica**, projekt Linear → projekt Hive5 (lub tablica); komponent/etykieta → repo (opcjonalnie) |
| GitHub / Sentry webhooki | repo → projekt | repo → **repo projektu** (→ projekt); `sentryProject` per repo |
| kanały czatu | 0..1 projekt | 0..1 projekt + opcjonalnie domyślna tablica (np. `#zespol-platnosci` → tablica „Płatności”) |
| uprawnienia / widoczność | wszyscy członkowie org | bez zmian w v1; zespół tablicy to na razie „kto jest w zespole” (filtry, powiadomienia), nie bariera dostępu — chyba że właściciel zdecyduje inaczej |

## 7. Migracja z dzisiejszych danych (wariant A)

Każdy krok idempotentny, nowe pliki migracji (zastosowanych się nie edytuje, `AGENTS.md` §4):

1. **Core** (`0xx_core_project_repos.sql`): tabela `project_repos (id, org_id, project_id, slug,
   name, role, description, source_kind, source, default_branch, sentry_project, position,
   created_at, archived_at)`. Dla każdego projektu z `repoPath` / `repoUrl` / `githubRepo` (albo z
   mapowaniem w Integracje → GitHub) — jeden wiersz, `slug` = slug projektu. Pola w
   `projects.settings` zostają do odczytu (wsteczna zgodność), ale UI pisze już do `project_repos`.
   Core, bo repo czytają agents, knowledge, automations i tasks (FK tylko do niższych modułów).
2. **Tasks** (`4xx_tasks_boards.sql`): `task_boards (id, org_id, project_id, name, slug, position,
   linear_team_id, default_repo_ids uuid[], …)`; dla każdego projektu jedna tablica „Główna”;
   `task_columns.board_id` + `tasks.board_id` wypełnione tą tablicą; `tasks.repo_id` (plain uuid
   albo FK do core) puste. **Numeracja zostaje per projekt** (`task_counters` bez zmian), więc
   istniejące klucze zadań się nie zmieniają.
3. **Knowledge** (`7xx_knowledge_code_per_repo.sql`): `knowledge_code_repos` przechodzi na klucz
   `repo_id` (nowa tabela + przeniesienie wiersza istniejącego projektu do jego jedynego repo albo
   dodanie kolumny i zmiana PK — do ustalenia w zadaniu).
4. **Agents**: `WorkspaceManager.repoFor(repo)` zamiast `repoFor(project)`; klon w
   `<HIVE_DATA_DIR>/repos/<repoId>` (istniejący katalog `repos/<projectId>` przenoszony / używany dla
   pierwszego repo); `agent_permission_rules.repo_id` (nullable) dla reguł plikowych.
5. **Hive5 Core**: `repos` w `runner.json` + fallback z `projects`.
6. **Linear**: `projectMapping` rozszerzone o tablicę („ENG => platforma/zamowienia”); bez
   mapowania — tablica domyślna projektu (dzisiejsze zachowanie).

Po migracji przypadek 1 wygląda i działa jak dziś.

## 8. Rekomendacja

**Wariant A, wdrażany etapami**, z ukrytą hierarchią dla małych projektów:

- projekt = produkt / jednostka zasad, wiedzy i reguł (jak dziś);
- tablica = proces zespołu (własne kolumny, zespół, zespół Linear), ≥ 1 na projekt;
- repozytorium = miejsce pracy agenta, 0..N na projekt, z rolą i opisem;
- górny pasek wybiera **projekt**, ekran Zadań wybiera **tablicę**;
- agent wybiera repo jawnie (run → zadanie → tablica → jedyne repo), a przy niejednoznaczności
  pyta człowieka zamiast zgadywać;
- reguły, autonomia, stop-reguły i wiedza zostają na poziomie projektu; jedyny nowy zakres w v1 to
  `repo_id` przy plikowych regułach „Zawsze pozwalaj”.

Dlaczego nie B: utrwala „repo = projekt”, czyli dokładnie to założenie, które nie pasuje do
zespołów, i wymaga nowego poziomu w kaskadach D25/D32/D33. Dlaczego nie C: tańszy na start, ale
zespoły nie dostają własnego procesu, a przejście potem na prawdziwe tablice to druga migracja.

## 9. Zadania wdrożeniowe (po decyzji)

Kolejność ma znaczenie; 1–3 dają już wartość dla przypadku 2.

1. **Decyzja `Dn`** w `docs/decisions.md`: model projekt / tablica / repo, co wybiera górny pasek,
   zasady repo routingu.
2. **Repozytoria projektu (core + UI)**: `project_repos`, `IdentityService.listProjectRepos`,
   kontrakty (`ProjectRepo`), migracja z `projects.settings`; Ustawienia → Projekt → „Repozytoria”
   (lista, rola, opis, gałąź); Integracje → GitHub mapuje repo, nie projekt.
3. **Tablice (tasks)**: `task_boards`, `board_id` w kolumnach i zadaniach, REST
   `/projects/:id/boards`, przełącznik tablic w Zadaniach, „Wszystkie tablice”, pole „Tablica” w
   tworzeniu zadania, pamięć ostatniej tablicy; zdarzenia z `boardId`.
4. **Repo w zadaniu i repo routing (agents)**: `tasks.repo_id`, `context.repoId`, kolejność
   rozstrzygania, `WorkspaceManager` per repo, mapa repo w prompcie, pole „Repozytorium” w „Zleć
   zadanie”, prośba o wybór (`request_decision`) dla startów bez UI.
5. **Indeks kodu per repo (knowledge)**: klucz `repo_id`, opt-in per repo, `search_code`/`read_code`
   z parametrem `repo`, Wiedza → Kod z listą repo.
6. **Hive5 Core: mapowanie repo → ścieżka** (protokół w trzech miejscach, capability, fallback z
   `projects`), UI urządzenia: ścieżka per repo.
7. **Linear: zespół → tablica** (mapowanie, stany per tablica, push statusu), opcjonalnie
   komponent/etykieta → repo.
8. **Webhooki GitHub/Sentry i CI checks per repo** (`automations`): `repo` z payloadu → repo
   projektu; reguły bramek z checkami CI wskazują repo.
9. **Reguły plikowe per repo**: `agent_permission_rules.repo_id`, dopasowanie tylko w worktree
   tego repo; widok w Ustawienia › Reguły zgód.
10. **Kanały ↔ tablice**: opcjonalna domyślna tablica kanału (zadanie z wiadomości trafia na
    tablicę zespołu).
11. **Sprzątanie kontekstu**: usunięcie `UserSettings.dashboard.projectId`, ostatnie lokalne
    selecty-filtry (część już w toku w innych zadaniach).
12. *(v2, tylko na życzenie)* **Zadania wielorepo**: kilka worktree na zadanie, przegląd i PR per
    repo.

## 10. Pytania do właściciela

1. Czy „projekt” = produkt (np. cała platforma mikroserwisów), a „tablica” = zespół? Czy są
   tablice, które nie są zespołem (np. „Bugi”, „Release”)?
2. Czy zespół tablicy to tylko etykieta (filtry, powiadomienia), czy też **ogranicza widoczność**
   (inni członkowie organizacji nie widzą tablicy)? Dziś projekty nie mają członków.
3. Numeracja zadań: per projekt (`PLAT-42` niezależnie od tablicy — propozycja) czy per tablica
   (`PAY-12`, `ORD-7`)?
4. Zadanie przekrojowe w kilku repo: wystarczą podzadania po jednym repo (v1), czy potrzebne jest
   jedno zadanie z kilkoma worktree i kilkoma PR?
5. Gdy repo jest niejednoznaczne: UI wymaga wyboru przed startem + agent pyta przy startach bez UI
   (propozycja), czy zawsze pyta agent?
6. Czy górny pasek ma wybierać tylko projekt (propozycja), czy projekt + tablicę?
7. Linear: zespół Linear = tablica Hive5, a projekt Linear = projekt Hive5? Czy u Ciebie bywa
   odwrotnie (jeden zespół Linear obsługuje kilka projektów)?
8. Czy potrzebny jest osobny poziom autonomii / reguł per repo (np. `payments` zawsze Ask) już w v1,
   czy wystarczy projekt + `repo_id` przy regułach plikowych?
9. Indeks kodu: indeksować wszystkie repo projektu, czy opt-in per repo (propozycja)?
10. Czy kanały zespołów mają mieć domyślną tablicę (zadanie z wiadomości w `#zespol-platnosci`
    trafia na tablicę „Płatności”)?
