# catalog — zawartość marketplace

Wbudowane elementy marketplace Hive5 (PLAN §6). Ładuje je moduł `marketplace`
(`apps/server/src/modules/marketplace/catalog.ts`) przy starcie i po `POST /api/marketplace/catalog/reload`.
Pluginy kodowe (app/provider) leżą w `/plugins/<slug>/<wersja>` i pojawiają się w marketplace automatycznie.

```
catalog/
  agents/<slug>/<semver>/       manifest.json (kind: agent, sekcja "agent") + AGENT.md (instrukcje)
  skills/<slug>/<semver>/       manifest.json (kind: skill) + SKILL.md (Agent Skills: frontmatter name/description)
  guidelines/<slug>/<semver>/   manifest.json (kind: guideline) + GUIDELINE.md
  workflows/<slug>/<semver>/    manifest.json (kind: workflow) + workflow.json   → format: workflows/README.md
  automations/<slug>/<semver>/  manifest.json (kind: automation) + automation.json → format: automations/README.md
  apps/<slug>/<semver>/         listingi app/provider BEZ kodu (np. codex „wkrótce”); gdy istnieje plugins/<slug>, wygrywa plugin
```

## Zasady

- **Wersje są niemutowalne.** Zmiana = nowy katalog wersji (semver) + wpis w `changelog` manifestu
  (najnowszy na górze, z historią poprzednich). Organizacje z zainstalowaną starszą wersją zobaczą
  „Dostępna aktualizacja” i changelog od swojej wersji.
- Manifest waliduje `manifestSchema` z `@hive/plugin-sdk` (`kind`, `slug` = nazwa katalogu,
  `version` = nazwa katalogu wersji, `name`, `description`, `author`, `icon` (emoji), `category`,
  `tags`, `changelog`, `dependencies`).
- `sha256` liczony jest automatycznie (`hashPluginDir`: wszystkie pliki poza manifest.json). Jeśli
  manifest deklaruje `sha256`, musi się zgadzać — inaczej wersja jest odrzucana.
- **Zależności:** `dependencies.skills | apps | agents | guidelines` jako `"slug"` albo `"slug@^1.0.0"`.
  Dla agentów `agent.skills` i `agent.apps` też są zależnościami. Automatyzacje mogą dodatkowo
  deklarować `dependencies.workflows` (rozszerzenie modułu marketplace). Instalacja elementu
  instaluje brakujące zależności (najwyższa wersja spełniająca zakres), odinstalowanie usuwa
  zależności zainstalowane tylko „przy okazji”, o ile nic innego ich nie używa.
- Treści dla ludzi i agentów piszemy po polsku; nazwy techniczne (slugi, pola) po angielsku.
- Każda zmiana katalogu jest sprawdzana testem `apps/server/src/modules/marketplace/starter-catalog.test.ts`
  (poprawne manifesty i formaty, zależności rozwiązywalne, workflow/automatyzacje deklarują
  wszystko, czego używają).

## Katalog startowy

| Rodzaj | Elementy |
|---|---|
| Agenci | Code Reviewer, Product Discovery, Tech Planner, Implementer, QA Tester, Bug Triager, Kronikarz (digest) |
| Skille | review-checklist, security-review, product-discovery, prd-writing, technical-planning, incremental-implementation, test-strategy, bug-triage, root-cause-analysis, daily-digest |
| Zasady | TypeScript, Python, Go, Ruby, Rust, Git i pull requesty |
| Workflow | Feature delivery, Bugfix z Sentry, Code review PR |
| Automatyzacje | Nowy błąd w Sentry → zadanie + bugfix, Nowy PR → Code Reviewer, Codzienny digest o 9:00 |
| Aplikacje / providerzy | GitHub, Linear, Sentry, Claude (z `/plugins`), Codex (wkrótce) |

## Elementy organizacji

Użytkownicy tworzą własne skille, zasady, agentów, workflow i automatyzacje w UI („Utwórz własny”).
Są przechowywane w bazie (`marketplace_org_items`) jako wersje robocze, a po
„Publikuj do marketplace organizacji” stają się niemutowalną wersją widoczną tylko w tej organizacji
(materializowaną do `<HIVE_DATA_DIR>/marketplace/orgs/<orgId>/<kind>s/<slug>/<wersja>/` w tym samym
układzie plików co katalog wbudowany).
