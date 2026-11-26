---
name: root-cause-analysis
description: Szukanie przyczyny źródłowej błędu (nie tylko objawu) — hipotezy, dowody w kodzie i logach, test regresyjny i krótki raport z wnioskami. Używaj przed poprawką błędu produkcyjnego oraz po incydencie.
---

# Analiza przyczyny źródłowej (RCA)

Poprawka objawu bez zrozumienia przyczyny wraca jako kolejny błąd. Celem jest odpowiedź:
**dlaczego to się stało i dlaczego nasz proces tego nie złapał**.

## Metoda
1. **Opisz objaw precyzyjnie** — co, gdzie, od kiedy, jak często, kogo dotyczy.
2. **Oś czasu** — deploye, zmiany konfiguracji, migracje, zmiany u dostawców w okolicy
   `firstSeen`. `git log -p --since … -- <pliki ze stack trace>` i `git blame` linii z błędem.
3. **Hipotezy** — wypisz 2–5 możliwych przyczyn. Dla każdej: jaki dowód ją potwierdzi lub
   obali i jak tanio go zdobyć.
4. **Weryfikacja** — reprodukcja lokalna lub test, odczyt danych (tylko do odczytu!), logi.
   Odrzucaj hipotezy dowodami, nie intuicją.
5. **5× dlaczego** — od objawu do przyczyny w kodzie i dalej do przyczyny procesowej:
   > Wyjątek `TypeError` → `user.settings` jest `null` → użytkownicy z SSO nie mają rekordu
   > ustawień → migracja tworzyła rekord tylko przy rejestracji e-mailem → brak testu dla
   > ścieżki SSO → brak kryterium akceptacji dla SSO w PRD.
6. **Test regresyjny** — napisz test, który failuje przed poprawką. To warunek konieczny poprawki.
7. **Poprawka minimalna** + osobno lista działań zapobiegawczych (walidacja, alert, test,
   zmiana procesu).

## Pułapki
- Korelacja z deployem to nie dowód — sprawdź, czy zmieniony kod jest na ścieżce błędu.
- „Nie da się odtworzyć” często oznacza inne dane, strefę czasową, uprawnienia lub wyścig.
- Nie zmieniaj danych produkcyjnych w trakcie analizy.

## Raport

```markdown
# RCA: <objaw>
**Wpływ:** … **Okno czasowe:** … **Wykrycie:** Sentry / użytkownik
## Przyczyna źródłowa
## Dlaczego nie wykryliśmy wcześniej
## Poprawka (link do PR) i test regresyjny
## Działania zapobiegawcze (właściciel, termin)
```

Zapisz raport w wiedzy projektu (typ `note`, tag `rca`) — kolejne triaże go znajdą.
