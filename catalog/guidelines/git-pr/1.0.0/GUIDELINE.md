# Zasady: Git i pull requesty

## Gałęzie
- `main` jest zawsze wdrażalny i chroniony (wymagane review + zielone CI, brak force-push).
- Gałęzie krótkotrwałe: `<typ>/<numer-zadania>-<krótki-opis>`, np. `feat/HIVE-142-eksport-csv`,
  `fix/HIVE-150-null-w-ustawieniach`. Żyją dni, nie tygodnie.
- Aktualizacja z `main` przez rebase (dla własnej gałęzi) — bez merge-commitów „Merge main into …”.

## Commity
- Format **Conventional Commits**: `<typ>(<zakres>): <opis w trybie rozkazującym>`
  - typy: `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `build`, `ci`, `chore`, `revert`;
  - zmiana łamiąca kontrakt: `feat(api)!: …` + sekcja `BREAKING CHANGE:` w treści.
- Tytuł ≤ 72 znaki, bez kropki. Treść: **dlaczego** (co było problemem), nie tylko co.
- Jeden logiczny krok na commit; każdy commit się kompiluje i przechodzi testy.
- Odwołanie do zadania w stopce: `Refs: HIVE-142` / `Fixes: HIVE-150`.
- Commity agentów mają stopkę `Co-Authored-By:` wskazującą agenta i osobę, w imieniu której działał.

```text
fix(tasks): nie gubić ostatniej wiadomości przy tworzeniu zadania z wątku

Transkrypt był budowany z kursora wykluczającego ostatni element, przez co
zadania z wątków tracił odpowiedź, która zwykle zawiera decyzję.

Fixes: HIVE-150
```

## Pull requesty
- Mały i skupiony: cel ≤ 400 linii zmian logiki. Refaktor i zmiana zachowania w osobnych PR-ach.
- Tytuł jak commit (Conventional Commits). Opis według szablonu:

```markdown
## Co i dlaczego
## Jak przetestowano
<komendy i wynik, zrzuty dla UI (jasny i ciemny motyw, telefon)>
## Ryzyka i plan wycofania
## Zadanie / PRD
```

- Draft, dopóki nie jest gotowy do recenzji; autor sam przegląda diff przed prośbą o review.
- Recenzja w ciągu 1 dnia roboczego. Uwagi z prefiksem `[blocker] / [major] / [minor] / [nit] /
  [question]`; autor odpowiada na każdą (poprawione / dyskusja) i sam rozwiązuje wątki po poprawce.
- Merge: **squash** z tytułem PR (historia `main` = lista zmian), po zielonym CI i ≥ 1 akceptacji
  (2 dla zmian w auth, płatnościach, migracjach danych).
- Po merge gałąź jest usuwana; wdrożenie i obserwacja metryk/Sentry przez autora.

## Zakazy
- Sekrety, pliki `.env`, dane osobowe, duże binaria w repozytorium.
- `git push --force` na współdzielone gałęzie (na własną — tylko `--force-with-lease`).
- Commity „fix”, „wip”, „poprawki” w historii `main`.
