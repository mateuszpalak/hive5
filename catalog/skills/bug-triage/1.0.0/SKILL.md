---
name: bug-triage
description: Triaż zgłoszeń błędów (Sentry, zgłoszenia użytkowników, Linear) — ustalenie wpływu, ważności, duplikatów, reprodukcji i właściciela oraz decyzja, czy błąd wymaga poprawki teraz. Używaj, gdy pojawia się nowy błąd lub alert.
---

# Triaż błędów

Triaż ma w kilka minut odpowiedzieć: **jak bardzo boli, kogo, od kiedy i co robimy dalej**.
Nie naprawiaj błędu w trakcie triażu — zbierz fakty dla osoby/agenta, który będzie poprawiał.

## 1. Zbierz fakty
Z Sentry (lub innego źródła) odczytaj:
- typ i komunikat wyjątku, stack trace (pierwsza ramka **w naszym kodzie**), wersja/release,
  środowisko;
- liczba zdarzeń i użytkowników, pierwsze i ostatnie wystąpienie, trend (rośnie po deployu?);
- tagi: przeglądarka/OS/urządzenie, endpoint, organizacja/tenant;
- breadcrumbs i kontekst żądania (bez kopiowania danych osobowych do zadania).

## 2. Duplikaty i powiązania
- Wyszukaj podobne zadania i dokumenty (`search_knowledge`, tablica zadań, Linear).
- Sprawdź, czy błąd pojawił się po konkretnym release/PR (porównaj `firstSeen` z historią
  wdrożeń i commitami w plikach ze stack trace).

## 3. Oceń ważność

| Ważność | Kryteria | Reakcja |
|---|---|---|
| **P0 krytyczny** | utrata/wyciek danych, bezpieczeństwo, kluczowy scenariusz niedostępny dla wielu | natychmiast, powiadom zespół |
| **P1 wysoki** | kluczowa funkcja nie działa dla części użytkowników, brak obejścia | w bieżącym cyklu |
| **P2 średni** | funkcja działa z obejściem lub dotyczy niewielu | planowo |
| **P3 niski** | kosmetyka, szum (np. błędy rozszerzeń przeglądarki, boty) | backlog lub ignoruj |

Szum (błędy spoza naszego kodu, przerwane żądania klienta, znane i zaakceptowane) oznacz jako
**nie wymaga poprawki** i zaproponuj regułę filtrowania w Sentry.

## 4. Reprodukcja
Zaproponuj minimalne kroki reprodukcji albo test, który powinien failować. Jeśli nie da się
odtworzyć — wypisz hipotezy i jakich danych/logów brakuje.

## 5. Wynik
Zaktualizuj zadanie: tytuł (objaw, nie przyczyna), opis z faktami, link do Sentry, ważność,
etykiety (`bug`, obszar), sugerowany właściciel/obszar kodu, kroki reprodukcji, hipotezy.
Zakończ blokiem JSON (używa go workflow bugfix):

```json
{ "severity": "P1", "actionable": true, "duplicateOf": null, "suspectedArea": "apps/server/src/modules/tasks", "reproducible": true }
```
