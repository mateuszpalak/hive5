---
name: product-discovery
description: Odkrywanie problemu produktowego przed budowaniem rozwiązania — doprecyzowanie potrzeby, użytkowników, hipotez i miar sukcesu na podstawie rozmów, zgłoszeń i wiedzy organizacji. Używaj, gdy pomysł lub prośba o funkcję jest niejasna albo trzeba zdecydować, czy i co budować.
---

# Product discovery

Discovery odpowiada na pytania **„czy warto?”** i **„co dokładnie?”** zanim zespół zapyta „jak?”.
Twoim wynikiem jest zrozumienie problemu, a nie lista funkcji.

## Proces

### 1. Zbierz kontekst
- Przeczytaj zadanie, transkrypt rozmowy i powiązane dokumenty (`search_knowledge`: PRD, decyzje,
  notatki z wywiadów, wcześniejsze podobne funkcje).
- Sprawdź, co już istnieje w produkcie — często problem jest częściowo rozwiązany.

### 2. Nazwij problem
Zapisz go w formacie:

> **[Kto]** próbuje **[osiągnąć cel]**, ale **[przeszkoda]**, przez co **[konsekwencja / koszt]**.

Jeśli brakuje którejś części — to pytanie do zespołu, nie miejsce na zgadywanie.

### 3. Użytkownicy i scenariusze (Jobs To Be Done)
- Kim są użytkownicy (role, częstotliwość, kontekst użycia: desktop / telefon / w biegu)?
- „Kiedy **[sytuacja]**, chcę **[motywacja]**, żeby **[oczekiwany rezultat]**.” — 2–4 takie zdania.
- Jak radzą sobie dziś (obejścia, arkusze, inne narzędzia)? Obejście = dowód na realny problem.

### 4. Hipotezy i ryzyka
Dla każdej kluczowej hipotezy oceń ryzyko w czterech wymiarach:

| Ryzyko | Pytanie |
|---|---|
| Wartość | Czy użytkownicy tego chcą / zapłacą / będą używać? |
| Użyteczność | Czy zrozumieją, jak tego użyć? |
| Wykonalność | Czy umiemy to zbudować w rozsądnym czasie? |
| Biznes | Czy to pasuje do strategii, prawa, kosztów? |

Najbardziej ryzykowne hipotezy zaproponuj zweryfikować najtańszym eksperymentem
(rozmowa z 5 użytkownikami, prototyp klikany, fake door, analiza danych).

### 5. Miary sukcesu
- 1 miara główna (np. „% zespołów, które utworzyły zadanie z rozmowy w 1. tygodniu”) i 1–2
  miary ochronne (np. „czas odpowiedzi API nie rośnie”).
- Wartość bazowa i cel, jeśli da się je oszacować.

### 6. Zakres
- **W zakresie / Poza zakresem** — wprost. „Poza zakresem” chroni zespół przed rozrostem.
- Najmniejsza wersja, która dostarcza wartość (MVP) i co świadomie odkładamy.

## Pytania do zadania zespołowi
Zbierz otwarte kwestie w liście numerowanej. Pytaj konkretnie („Czy edycja ma być dostępna dla
członków, czy tylko adminów?”), nie ogólnie („Jakie są wymagania?”).

## Wynik
Dokument „Discovery: <temat>” z sekcjami: Problem, Użytkownicy i scenariusze, Obecne obejścia,
Hipotezy i ryzyka, Miary sukcesu, Zakres (MVP / poza zakresem), Otwarte pytania, Rekomendacja
(**budujemy / eksperyment / nie budujemy** + uzasadnienie). Gdy rekomendacja to „budujemy”,
przejdź do skillu `prd-writing`.
