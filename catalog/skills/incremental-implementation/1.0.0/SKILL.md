---
name: incremental-implementation
description: Implementacja zmian w repozytorium małymi, przetestowanymi krokami według planu — praca w worktree zadania, testy najpierw, czyste commity i pull request gotowy do recenzji. Używaj, gdy masz napisać lub poprawić kod produkcyjny.
---

# Implementacja przyrostowa

## Zanim zaczniesz
1. Przeczytaj zadanie, plan techniczny i kryteria akceptacji. Jeśli planu nie ma, a zmiana jest
   większa niż kilka plików — poproś o niego (`request_approval`) zamiast improwizować.
2. Pracujesz w worktree zadania (osobna gałąź). Sprawdź `git status` — zaczynasz od czystego stanu.
3. Uruchom istniejące testy i linter, żeby znać stan wyjściowy. Jeśli coś już nie przechodzi —
   zanotuj to w opisie PR, nie naprawiaj „przy okazji” bez uzgodnienia.
4. Przeczytaj zasady projektu dla języka (guidelines) — mają pierwszeństwo przed Twoimi nawykami.

## Pętla dla każdego kroku planu
1. **Test, który failuje** — napisz test opisujący oczekiwane zachowanie (z kryterium akceptacji).
   Uruchom go i upewnij się, że failuje z właściwego powodu.
2. **Minimalna implementacja** — tyle kodu, ile trzeba, by test przeszedł. Naśladuj istniejące
   wzorce w module (nazewnictwo, obsługa błędów, struktura plików).
3. **Refaktor** — usuń duplikację, popraw nazwy; testy cały czas zielone.
4. **Weryfikacja** — testy modułu, typecheck, linter. Dopiero potem następny krok.
5. **Commit** — jeden logiczny krok = jeden commit w formacie z zasad Git & PR.

## Zasady
- Nie zmieniaj publicznych kontraktów bez kroku w planie. Zmiany kompatybilne wstecz.
- Nie dodawaj zależności bez uzasadnienia w opisie PR.
- Bez TODO bez numeru zadania, bez zakomentowanego kodu, bez `console.log`/`print` debugowych.
- Błędy obsługuj jawnie; komunikaty dla użytkownika po polsku, logi techniczne po angielsku.
- Sekrety tylko z konfiguracji/zmiennych środowiskowych.
- Gdy utkniesz na > 2 próbach z tym samym problemem — opisz, co próbowałeś, i poproś człowieka.

## Pull request
Gdy wszystkie kroki są gotowe:
- tytuł w formacie Conventional Commits, opis: **Co i dlaczego**, **Jak przetestowano**
  (komendy + wynik), **Ryzyka / plan wycofania**, link do zadania i PRD, zrzuty ekranu dla UI;
- checklista kryteriów akceptacji z odhaczeniem, które są spełnione i jak to sprawdzono;
- PR jak najmniejszy; jeśli urósł > ~400 linii logiki — zaproponuj podział.

## Wynik kroku workflow
Podsumuj: zmienione pliki, wykonane komendy testowe z wynikiem, link do PR, rzeczy niedokończone.
Zakończ blokiem JSON:

```json
{ "prUrl": "https://github.com/…/pull/123", "testsPassed": true, "notes": "" }
```

Jeśli to poprawka po recenzji lub nieudanych testach — odnieś się do każdej uwagi
(poprawione / nie zgadzam się, bo …).
