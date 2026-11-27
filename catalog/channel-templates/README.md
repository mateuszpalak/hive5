# channel-templates — szablony kanałów

Rodzaj elementu marketplace `channel-template` (PLAN §15.1 p.10). Szablon opisuje kanał, który
powstaje po kliknięciu „Nowy kanał z szablonu”: typ, widoczność, wzorzec nazwy, temat, dokument
startowy (canvas) ze zmiennymi, agentów dodawanych do kanału, przypięte workflow i automatyzacje
oraz czas życia kanału (TTL bezczynności).

```
channel-templates/<slug>/<semver>/
  manifest.json   kind: "channel-template", sekcja "channelTemplate"
  CANVAS.md       dokument startowy (gdy channelTemplate.canvas.entry = "CANVAS.md")
```

Sekcję `channelTemplate` waliduje `channelTemplateSpecSchema` z `@hive/contracts`
(`packages/contracts/src/channel-templates.ts`), a manifest moduł marketplace
(`apps/server/src/modules/marketplace/channel-template.ts`). Wersje są niemutowalne, a `sha256`
liczony jest jak dla innych rodzajów (wszystkie pliki poza manifest.json).

| pole | znaczenie |
|---|---|
| `type` | `incident`, `feature`, `sprint`, `project`, `custom` |
| `visibility` | `public` albo `private` |
| `namePattern` | wzorzec nazwy kanału, np. `inc-{{date}}-{{name}}` (po wypełnieniu zamieniany na slug) |
| `topic` | temat kanału (może używać zmiennych) |
| `variables` | pola formularza: `key`, `label`, `required`, `default` (może używać zmiennych wbudowanych, np. `{{date}}`), `help`, `type` (`text` albo `date` — pole daty) |
| `canvas` | `{ title, entry }` albo `{ title, body }`; `null` = bez dokumentu |
| `agents` | slugi agentów dodawanych do kanału |
| `workflows`, `automations` | slugi przypinane w nagłówku kanału |
| `ttlDays` | archiwizacja po tylu dniach bez aktywności; `null` = kanał stały |

Agenci, workflow i automatyzacje z szablonu są jego zależnościami: instalacja szablonu instaluje
je w organizacji.

Zmienne wbudowane (nie trzeba ich deklarować): `{{name}}` (temat kanału wpisany w formularzu),
`{{date}}` (dzisiejsza data, RRRR-MM-DD, w strefie czasowej osoby tworzącej kanał), `{{owner}}` / `{{creator}}` (kto tworzy kanał),
`{{project}}` (wybrany projekt), `{{channel}}` (ostateczna nazwa kanału — tylko w temacie
i dokumencie). Nieznana zmienna jest błędem walidacji katalogu.

Wbudowane szablony: **Incydent** (`incident`, TTL 7 dni, Bug Triager, workflow „Bugfix z Sentry”),
**Nowa funkcja** (`feature`, Product Discovery + Tech Planner, workflow „Feature delivery”, PRD),
**Sprint** (`sprint`, plan sprintu, TTL 30 dni), **Projekt** (`project-home`, kanał domowy
projektu z zasadami pracy).

Puste zmienne opcjonalne: w nazwie i temacie kanału są pomijane razem z pustymi nawiasami
i separatorami (`Sprint 4 (2026-11-30 – )` → `Sprint 4 (od 2026-11-30)`), a w dokumencie
startowym pojawiają się jako „do ustalenia”.
