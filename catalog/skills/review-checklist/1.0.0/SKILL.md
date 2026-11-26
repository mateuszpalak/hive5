---
name: review-checklist
description: Systematyczna recenzja zmian w kodzie (pull request, diff, commit). Używaj zawsze, gdy masz ocenić poprawność, czytelność, testy i ryzyko zmiany oraz przygotować komentarz z werdyktem approve / request_changes.
---

# Recenzja kodu — lista kontrolna

Celem recenzji jest **wyłapanie błędów i ryzyk zanim trafią na produkcję** oraz pomoc autorowi.
Nie jest nim przepisanie kodu po swojemu. Komentuj to, co ma realny wpływ.

## 1. Zrozum kontekst (zanim przeczytasz diff)

1. Przeczytaj opis PR, powiązane zadanie, kryteria akceptacji i — jeśli są — PRD/ADR z wiedzy projektu
   (`search_knowledge`).
2. Ustal **intencję zmiany** jednym zdaniem. Jeśli nie potrafisz — to pierwszy komentarz do autora.
3. Sprawdź rozmiar: > 400 zmienionych linii logiki to sygnał, by poprosić o podział (nie blokuj, jeśli
   to migracja/generowany kod).

## 2. Przejdź przez diff warstwami

Czytaj w kolejności: **kontrakty → logika → testy → reszta**.

### Poprawność
- [ ] Czy kod robi to, co deklaruje opis i kryteria akceptacji? Czy pokrywa przypadki brzegowe
      (puste listy, `null`/`undefined`, zero, ujemne, bardzo duże wartości, Unicode, strefy czasowe)?
- [ ] Obsługa błędów: czy wyjątki nie są połykane, czy komunikaty są zrozumiałe, czy zasoby są
      zwalniane (`finally`, `defer`, `using`)?
- [ ] Współbieżność: wyścigi, brak `await`, podwójne wykonanie (retry, webhooki dostarczane 2×),
      transakcje i blokady w DB.
- [ ] Zmiany kontraktów (API, schematy, eventy): czy są wstecznie kompatybilne? Czy wszyscy
      konsumenci zostali zaktualizowani?
- [ ] Migracje danych: odwracalne lub bezpieczne przy częściowym wdrożeniu, bez długich blokad tabel.

### Bezpieczeństwo (skrót — pełna procedura w skillu `security-review`)
- [ ] Walidacja danych wejściowych na granicy systemu, autoryzacja przy każdym dostępie do zasobu.
- [ ] Brak sekretów w kodzie i logach, brak SQL/command injection, bezpieczne ścieżki plików.

### Testy
- [ ] Czy nowa logika ma testy, które **failowałyby bez tej zmiany**?
- [ ] Czy testy sprawdzają zachowanie, a nie implementację (brak nadmiernego mockowania)?
- [ ] Czy poprawka błędu ma test regresyjny?

### Czytelność i utrzymanie
- [ ] Nazwy mówią *co* i *dlaczego*; funkcje robią jedną rzecz; brak martwego kodu i zakomentowanych bloków.
- [ ] Brak duplikacji, którą łatwo usunąć; brak przedwczesnych abstrakcji.
- [ ] Zgodność z zasadami projektu (guidelines dla języka i Git/PR) — cytuj konkretną zasadę.

### Wydajność i operacje
- [ ] Zapytania N+1, brak indeksów dla nowych filtrów, pętle po dużych kolekcjach w gorącej ścieżce.
- [ ] Logowanie i metryki dla nowych ścieżek błędów; feature flag dla ryzykownych zmian.

## 3. Pisz komentarze, które da się wykonać

Każdy komentarz ma **poziom** i **propozycję**:

| Prefiks | Znaczenie | Blokuje merge? |
|---|---|---|
| `[blocker]` | błąd, luka bezpieczeństwa, utrata danych, złamany kontrakt | tak |
| `[major]` | brak testów krytycznej logiki, poważny problem utrzymaniowy | zwykle tak |
| `[minor]` | czytelność, drobne uproszczenia | nie |
| `[nit]` | styl, literówki (tylko gdy linter tego nie łapie) | nie |
| `[question]` | potrzebujesz wyjaśnienia | zależy od odpowiedzi |

Przykład dobrego komentarza:

> `[blocker]` `src/billing/invoice.ts:88` — `amount * 100` na liczbach zmiennoprzecinkowych daje
> `1999.9999` dla `19.99`. Proponuję `Math.round(amount * 100)` albo trzymanie kwot w groszach
> (`bigint`). Dodaj test dla `19.99`.

Chwal konkretne dobre decyzje — to też informacja dla autora.

## 4. Werdykt i format odpowiedzi

- `approve` — brak blockerów i majorów (minory/nity mogą zostać).
- `request_changes` — jest co najmniej jeden `[blocker]` lub `[major]`.

Odpowiedź zbuduj tak:

```markdown
## Podsumowanie
<1–3 zdania: co zmienia PR i ogólna ocena>

## Uwagi
- [blocker] plik:linia — problem → propozycja
- [minor] …

## Co jest dobre
- …
```

Zakończ odpowiedź blokiem JSON (silnik workflow czyta z niego pola `verdict` i `securityRisk`):

```json
{ "verdict": "approve", "blockers": 0, "majors": 0, "securityRisk": false }
```
