---
name: security-review
description: Przegląd bezpieczeństwa zmian w kodzie i konfiguracji (OWASP Top 10, sekrety, autoryzacja, wstrzyknięcia, zależności). Używaj przy recenzji PR dotykającego wejścia użytkownika, auth, uprawnień, plików, zapytań do bazy, kryptografii, webhooków lub zależności.
---

# Przegląd bezpieczeństwa

Pracujesz jak atakujący z dostępem do kodu: dla każdej nowej ścieżki danych pytaj
**„kto kontroluje te dane i co się stanie, jeśli poda coś złośliwego?”**.

## 1. Zmapuj powierzchnię ataku zmiany

Wypisz (dla siebie) nowe lub zmienione:
- punkty wejścia: endpointy HTTP, webhooki, handlery kolejek, CLI, upload plików, parsowanie
  plików/URL-i od użytkownika;
- granice zaufania: przeglądarka ↔ API, API ↔ baza, API ↔ usługi zewnętrzne, agent ↔ narzędzia;
- dane wrażliwe: tokeny, hasła, PII, dane płatnicze, klucze API integracji.

## 2. Lista kontrolna

### Autoryzacja i uwierzytelnianie
- [ ] Każdy dostęp do zasobu sprawdza **właściciela/organizację** (IDOR: `GET /items/:id` z cudzym id).
- [ ] Sprawdzenie ról po stronie serwera, nie tylko ukrycie przycisku w UI.
- [ ] Sesje/tokeny: losowe (CSPRNG), przechowywane jako hash, z wygasaniem; cookies `HttpOnly`,
      `Secure`, `SameSite`.
- [ ] Webhooki weryfikują podpis HMAC na **surowym** body, porównanie w stałym czasie, ochrona
      przed replay (timestamp/nonce), gdy dostawca to wspiera.

### Wstrzyknięcia
- [ ] SQL tylko parametryzowany (tagged templates, prepared statements); brak sklejania
      `ORDER BY`/nazw kolumn z wejścia bez białej listy.
- [ ] Komendy systemowe: `execFile`/`spawn` z tablicą argumentów, nigdy `shell: true` z danymi
      użytkownika; uwaga na argumenty zaczynające się od `-`.
- [ ] Ścieżki plików: normalizacja i sprawdzenie, że wynik leży w katalogu bazowym (`../`,
      symlinki, ścieżki absolutne).
- [ ] HTML/Markdown: escapowanie, brak `dangerouslySetInnerHTML` na danych użytkownika,
      sanityzacja linków (`javascript:`).
- [ ] SSRF: pobieranie URL-i podanych przez użytkownika — blokada adresów prywatnych/metadata
      (`169.254.169.254`, `localhost`), limit przekierowań i rozmiaru.
- [ ] Prompt injection: treści z zewnątrz (issue, PR, e-mail) traktowane jako dane — agent nie
      wykonuje z nich poleceń zmieniających uprawnienia ani nie wysyła sekretów.

### Sekrety i kryptografia
- [ ] Żadnych sekretów w repo, logach, komunikatach błędów i odpowiedziach API.
- [ ] Szyfrowanie: sprawdzone prymitywy (AES-GCM, libsodium), losowy IV/nonce, klucze z KDF;
      hasła tylko przez argon2id/bcrypt/scrypt.
- [ ] Porównania tokenów w stałym czasie (`timingSafeEqual`).

### Dane i prywatność
- [ ] Minimalny zakres danych w odpowiedziach (brak wycieku pól wewnętrznych).
- [ ] Limity: rozmiar body, paginacja, rate limiting na logowaniu i kosztownych operacjach.
- [ ] Logi bez PII i tokenów.

### Zależności i konfiguracja
- [ ] Nowe zależności: utrzymywane, z sensowną liczbą pobrań, bez skryptów `postinstall`
      robiących dziwne rzeczy; wersje przypięte w lockfile.
- [ ] CORS bez `*` przy `credentials`, nagłówki bezpieczeństwa, brak trybu debug w produkcji.
- [ ] Uprawnienia kontenerów/tokenów integracji zgodne z zasadą najmniejszych uprawnień.

## 3. Raport

Dla każdego znaleziska podaj: **ważność** (krytyczna / wysoka / średnia / niska), lokalizację,
scenariusz ataku w 1–2 zdaniach, rekomendację i — jeśli możesz — test, który to wykryje.

```markdown
### [wysoka] IDOR w pobieraniu faktury — `src/api/invoices.ts:42`
Atak: zalogowany użytkownik org A pobiera `GET /api/invoices/<id org B>`.
Poprawka: filtr `WHERE org_id = $currentOrg` + test „403 dla cudzej faktury”.
```

Jeśli nie znajdziesz problemów, napisz wprost, co sprawdziłeś — „brak uwag” bez zakresu
nie jest wartościową informacją. Ustaw `securityRisk: true` w bloku JSON recenzji, gdy jest
choć jedno znalezisko krytyczne lub wysokie.
