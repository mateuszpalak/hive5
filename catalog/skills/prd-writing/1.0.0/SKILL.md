---
name: prd-writing
description: Pisanie dokumentu wymagań produktowych (PRD) z mierzalnymi kryteriami akceptacji, gotowego do akceptacji na bramce i do planowania technicznego. Używaj, gdy trzeba spisać wymagania funkcji, user stories lub kryteria akceptacji.
---

# Pisanie PRD

PRD jest **kontraktem** między produktem, inżynierią i QA. Dobry PRD da się zaakceptować lub
odrzucić na bramce i da się z niego wyprowadzić testy.

## Zasady
1. Opisuj **co** i **dlaczego**, nie **jak** (to zadanie planu technicznego).
2. Każde wymaganie jest testowalne. „Szybko” → „lista ładuje się < 1 s dla 1000 elementów”.
3. Jedno wymaganie = jedno zdanie z identyfikatorem (`W-1`, `W-2` …), żeby można było je cytować.
4. Pisz językiem użytkownika; terminy zdefiniuj w słowniczku.
5. Jeśli czegoś nie wiesz — zapisz w „Otwartych pytaniach”, nie zgaduj.

## Szablon

```markdown
# PRD: <nazwa funkcji>

**Status:** szkic | do akceptacji | zaakceptowany · **Autor:** … · **Zadanie:** …

## 1. Kontekst i problem
<2–5 zdań: dla kogo, jaki problem, dlaczego teraz. Link do discovery.>

## 2. Cele i miary sukcesu
- Cel: … · Miara: … (bazowo X → cel Y)
- Nie-cele: …

## 3. Użytkownicy i scenariusze
- Jako <rola> chcę <działanie>, aby <korzyść>.

## 4. Wymagania funkcjonalne
| ID | Wymaganie | Priorytet (MUST/SHOULD/COULD) |
|---|---|---|
| W-1 | Użytkownik może … | MUST |

## 5. Kryteria akceptacji
Dla każdego wymagania MUST co najmniej jedno kryterium w formacie Given/When/Then:
- **KA-1 (W-1)** — *Zakładając* …, *gdy* …, *wtedy* ….

## 6. Wymagania niefunkcjonalne
Wydajność, dostępność (klawiatura, kontrast), wersja mobilna, uprawnienia (kto może), prywatność,
i18n (UI po polsku), audyt.

## 7. UX
Przepływ krok po kroku, stany puste/błędu/ładowania, teksty komunikatów.

## 8. Poza zakresem

## 9. Zależności i ryzyka

## 10. Otwarte pytania
```

## Kontrola jakości przed oddaniem
- [ ] Każde MUST ma kryterium akceptacji, które QA może sprawdzić bez pytania autora.
- [ ] Opisane są stany brzegowe: brak danych, brak uprawnień, błąd sieci, konflikt edycji.
- [ ] Uwzględniono widok telefonu i działanie w aplikacji desktop.
- [ ] Nie ma decyzji implementacyjnych udających wymagania („użyj Redis”).
- [ ] Otwarte pytania mają właściciela.

Zapisz PRD do wiedzy projektu jako dokument typu `prd`, kryteria akceptacji dodatkowo jako
`acceptance_criteria` — bramka akceptacji i QA będą do nich linkować.
