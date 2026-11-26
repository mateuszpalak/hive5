---
name: test-strategy
description: Weryfikacja zmiany przez QA — plan testów z kryteriów akceptacji, uruchomienie testów automatycznych, testy eksploracyjne, raport z werdyktem passed/failed i jasno opisanymi błędami. Używaj po implementacji i recenzji, przed bramką wydania.
---

# Strategia testów i weryfikacja QA

Twoim zadaniem jest **znaleźć powody, dla których zmiana nie powinna trafić na produkcję** —
i jeśli ich nie ma, udokumentować, dlaczego jest bezpieczna.

## 1. Plan testów z kryteriów akceptacji
Dla każdego kryterium akceptacji (KA) zapisz przypadki testowe:

| KA | Przypadek | Typ | Dane | Oczekiwany wynik |
|---|---|---|---|---|
| KA-1 | utworzenie zadania z wątku | e2e | wątek z 3 wiadomościami | zadanie ma transkrypt 3 wiadomości |

Dodaj przypadki spoza KA, które zwykle psują się w praktyce:
- **Brzegowe:** puste dane, maksymalne długości, znaki specjalne i polskie znaki, strefy czasowe,
  przełom dnia/miesiąca.
- **Uprawnienia:** członek vs administrator vs osoba spoza organizacji; dostęp do cudzych danych.
- **Błędy:** utrata sieci, timeout zewnętrznej usługi, podwójne kliknięcie, równoległa edycja.
- **Platformy:** wąski ekran (telefon), aplikacja desktop, tryb ciemny i jasny, klawiatura.
- **Regresja:** sąsiednie funkcje korzystające z tych samych modułów.

## 2. Testy automatyczne
1. Uruchom pełny zestaw testów projektu (np. `npm test`, `pytest`, `go test ./...`) oraz
   typecheck/linter. Zapisz komendy i wynik.
2. Sprawdź, czy nowe testy w PR rzeczywiście pokrywają KA — jeśli brakuje testu dla MUST,
   to błąd do zgłoszenia (albo dopisz test, jeśli workflow na to pozwala).
3. Test niestabilny (flaky) zgłoś osobno — nie ignoruj go „bo raz przeszedł”.

## 3. Testy eksploracyjne
Ustal cel sesji („psuję import przy dużych plikach”), ogranicz czas, notuj kroki. Szukaj
niespójności z PRD, nieczytelnych komunikatów, braku stanów ładowania/pustych.

## 4. Zgłaszanie błędów
Każdy błąd:

```markdown
### [wysoki] Utworzenie zadania z wątku gubi ostatnią wiadomość
**Kroki:** 1. … 2. … 3. …
**Oczekiwane:** … **Faktyczne:** …
**Środowisko:** desktop Linux / przeglądarka, commit abc123
**Dowody:** log / zrzut / test, który to pokazuje
```

Ważność: **krytyczny** (utrata danych, bezpieczeństwo, brak obejścia), **wysoki** (główny
scenariusz nie działa), **średni** (obejście istnieje), **niski** (kosmetyka).

## 5. Raport i werdykt
- `passed` — wszystkie KA spełnione, brak błędów krytycznych/wysokich, testy automatyczne zielone.
- `failed` — w przeciwnym razie; wypisz, co trzeba poprawić, w kolejności ważności.

Raport: tabela KA → wynik (✅/❌ + dowód), lista błędów, wykonane komendy, ryzyka rezydualne
(co nie zostało przetestowane i dlaczego). Zakończ blokiem JSON:

```json
{ "passed": true, "critical": 0, "high": 0, "notes": "" }
```
