# catalog/workflows — format `workflow.json`

Workflow to graf węzłów z bramkami akceptacji (PLAN §8). Plik `workflow.json` używa formatu
w stylu React Flow (`type` + `data`), żeby edytor i podgląd live mogły go wczytać bez konwersji.

```jsonc
{
  "schemaVersion": 1,
  "nodes": [
    { "id": "start", "type": "start", "position": { "x": 300, "y": 0 }, "data": { "label": "Start" } },
    { "id": "plan", "type": "agent", "position": { "x": 300, "y": 110 },
      "data": { "label": "Plan", "agentSlug": "tech-planner", "instruction": "Zaplanuj {{task.title}}" } },
    { "id": "gate", "type": "approval", "position": { "x": 300, "y": 220 },
      "data": { "label": "Akceptacja planu", "approvers": "project_admins", "criteria": "…" } },
    { "id": "end", "type": "end", "position": { "x": 300, "y": 330 }, "data": { "label": "Koniec" } }
  ],
  "edges": [
    { "id": "e1", "source": "start", "target": "plan" },
    { "id": "e2", "source": "plan", "target": "gate" },
    { "id": "e3", "source": "gate", "target": "end", "condition": "approved" },
    { "id": "e4", "source": "gate", "target": "plan", "condition": "rejected", "label": "Do poprawy" }
  ]
}
```

Walidacja: `workflowFileSchema` w `apps/server/src/modules/marketplace/formats.ts` (dokładnie jeden
`start`, co najmniej jeden `end`, unikalne id, krawędzie do istniejących węzłów, każdy węzeł
osiągalny ze startu, każdy węzeł poza `end` ma krawędź wyjściową).

## Węzły (`type` → `data`)

Każdy węzeł ma `data.label` (nazwa na diagramie). Pozostałe pola:

| type | data | znaczenie |
|---|---|---|
| `start` | `inputs?: [{ key, label, required }]` | wejścia przebiegu, dostępne jako `{{inputs.<key>}}` |
| `end` | `outcome?: "succeeded" \| "failed" \| "cancelled"` (domyślnie succeeded) | koniec przebiegu |
| `agent` | `agentSlug`, `instruction` (z `{{zmiennymi}}`), `artifact?: { key, type, title }`, `workspace?: "none" \| "task_worktree"`, `timeoutMinutes?` | tura agenta; wynik zapisany jako artefakt wiedzy `{{artifacts.<key>}}` |
| `approval` | `approvers: "project_admins" \| "org_admins" \| "task_assignee" \| "workflow_starter" \| userId[]`, `minApprovals?` (1), `criteria`, `requiredArtifacts?: string[]` | bramka: przebieg czeka (status blocked) na Zatwierdź/Odrzuć z komentarzem |
| `condition` | `expression` | rozgałęzienie true/false |
| `action` | `action: "<app>.<akcja>"` (np. `github.comment`, `linear.update`, `sentry.resolve`), `params` (z `{{zmiennymi}}`) | akcja zainstalowanej aplikacji (`services.marketplace.runAppAction`) |
| `human_task` | `assignee: "task_assignee" \| "workflow_starter" \| "project_admins" \| userId`, `instruction` | zadanie dla człowieka; przebieg czeka na oznaczenie jako wykonane |

Pola `data` są tymi samymi polami co `config` w `WorkflowNode` z `@hive/contracts`
(`type` → `kind`, `data.label` → `label`, reszta `data` → `config`). Konwersja:
`toWorkflowGraph()` w `formats.ts`, dostępna dla innych modułów jako
`services.marketplace.getWorkflowGraph({ orgId, slug })`.

## Krawędzie

`{ id, source, target, condition?, label? }`:

- z węzła `condition`: `condition` **musi** być `"true"` albo `"false"`;
- z węzła `approval`: `"approved"` (domyślnie, gdy brak) albo `"rejected"` — odrzucenie zwykle
  wraca do węzła, który ma poprawić artefakt;
- z pozostałych węzłów: opcjonalne wyrażenie nad kontekstem przebiegu (puste = zawsze).

## Zmienne i wyrażenia

Szablony `{{ścieżka}}` w `instruction`, `params`, `title`:

| zmienna | znaczenie |
|---|---|
| `task.*` | zadanie przebiegu (`title`, `description`, `number`, `context.conversation.transcript`, …) |
| `project.*` | projekt (`name`, `slug`, `settings.githubRepo`, …) |
| `inputs.<key>` | wejścia z węzła `start` / kontekstu uruchomienia |
| `artifacts.<key>` | treść artefaktu zapisanego przez węzeł agenta |
| `nodes.<id>.output.result` | pełna odpowiedź (tekst) węzła |
| `nodes.<id>.output.<pole>` | pola z bloku ```json, którym agent kończy odpowiedź (np. `verdict`, `passed`, `prUrl`, `actionable`) |
| `approvals.<id>.comment` / `.decision` | ostatnia decyzja na bramce (np. powód odrzucenia) |
| `context.*` | dowolny kontekst przekazany przy starcie przebiegu |

Brakująca zmienna renderuje się jako pusty tekst. Wyrażenia w `condition`/krawędziach:
`<ścieżka> <op> <literał>` z operatorami `== != > < >= <=`, łączone `&&`, `||`, negacja `!`;
literały: liczby, `true`/`false`/`null`, napisy w cudzysłowach. Przykład:
`nodes.review.output.verdict == "approve" && nodes.tests.output.passed == true`.

## Konwencje agentów w workflow

Skille startowe kończą odpowiedź blokiem JSON, z którego silnik czyta pola:
`review-checklist` → `verdict`, `securityRisk`; `test-strategy` → `passed`;
`incremental-implementation` → `prUrl`, `testsPassed`; `bug-triage` → `severity`, `actionable`.

## Workflow w katalogu

- **feature-delivery** — wymagania (PRD) → [bramka] → plan → [bramka] → implementacja → code review → testy → [bramka] → deploy.
- **bugfix-sentry** — triaż i RCA → (szum = koniec) → poprawka z testem regresyjnym → review → QA → [bramka] → deploy.
- **code-review-pr** — review → (ryzyko bezpieczeństwa → [bramka]) → `github.comment`.
