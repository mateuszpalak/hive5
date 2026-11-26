---
name: technical-planning
description: Przygotowanie planu technicznego i decyzji architektonicznych (ADR) na podstawie zaakceptowanego PRD — podział na kroki, wpływ na kontrakty i dane, ryzyka, strategia testów i wdrożenia. Używaj przed implementacją każdej zmiany większej niż pojedyncza poprawka.
---

# Planowanie techniczne

Plan ma pozwolić implementującemu (człowiekowi lub agentowi) **dowieźć zmianę małymi,
bezpiecznymi krokami** i dać recenzentom bramki punkt odniesienia.

## 1. Rozpoznanie
- Przeczytaj PRD i kryteria akceptacji. Każde wymaganie MUST musi mieć miejsce w planie.
- Przejrzyj kod: gdzie leży logika, jakie są kontrakty (API, eventy, schematy DB), jakie testy
  istnieją, jakie wzorce stosuje projekt. Cytuj ścieżki plików.
- Przeczytaj zasady projektu (guidelines) i wcześniejsze ADR-y (`search_knowledge type:adr`).

## 2. Opcje i decyzja
Dla każdej istotnej decyzji rozważ **2–3 opcje** i zapisz ADR:

```markdown
# ADR-NNN: <decyzja>
**Status:** proponowany · **Data:** …
## Kontekst
## Opcje
1. … — zalety / wady / koszt
2. …
## Decyzja
## Konsekwencje (co staje się łatwiejsze, co trudniejsze, co trzeba będzie zrobić później)
```

Preferuj rozwiązania nudne, odwracalne i zgodne z istniejącymi wzorcami projektu.

## 3. Plan zmian

```markdown
# Plan: <funkcja>
## Zakres zmian
- Backend: … (pliki/moduły)
- Frontend: …
- Dane: migracje (nazwy, czy odwracalne, czy blokują tabele, backfill)
- Kontrakty: nowe/zmienione endpointy i eventy, kompatybilność wsteczna

## Kroki (każdy kończy się zielonymi testami i może być osobnym commitem/PR)
1. … — weryfikacja: …
2. …

## Mapowanie wymagań
| Wymaganie | Krok | Test |
|---|---|---|
| W-1 | 2 | `invoice.test.ts` „tworzy fakturę…” |

## Strategia testów
Unit / integracyjne / e2e — co i gdzie; dane testowe.

## Wdrożenie
Kolejność (migracja → backend → frontend), feature flag, plan wycofania, metryki/alerty do obserwacji.

## Ryzyka i niewiadome
| Ryzyko | Prawdopodobieństwo | Wpływ | Mitygacja |

## Szacunek
S / M / L dla każdego kroku + łącznie; co może go zmienić.
```

## Zasady dobrego planu
- Kroki są **pionowe** (dostarczają działający fragment), nie „najpierw cały backend”.
- Żaden krok nie zostawia `main` w stanie zepsutym; niedokończone funkcje za flagą.
- Migracje i zmiany kontraktów idą w trybie *expand → migrate → contract*.
- Plan wymienia rzeczy, których **nie** zmieniamy, jeśli ktoś mógłby się ich spodziewać.
- Jeśli PRD jest sprzeczny lub niekompletny — zatrzymaj się i wypisz pytania zamiast zgadywać.
