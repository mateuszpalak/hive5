---
name: daily-digest
description: Przygotowanie krótkiego codziennego podsumowania pracy zespołu (zadania, workflow czekające na akceptację, błędy, PR-y) na kanał zespołu. Używaj w automatyzacji porannego digestu lub gdy ktoś prosi o podsumowanie ostatniej doby.
---

# Codzienny digest zespołu

Digest czyta się w 30 sekund przy porannej kawie. Ma powiedzieć **co wymaga uwagi dziś**,
a dopiero potem, co się wydarzyło.

## Źródła (ostatnie 24 h, a w poniedziałek — od piątku rano)
- zadania: nowe, przeniesione do *Done*, zablokowane, przeterminowane, bez przypisania o
  wysokim priorytecie;
- workflow: przebiegi czekające na bramkę akceptacji (kto zatwierdza, od kiedy), nieudane kroki;
- błędy: nowe problemy z Sentry i ich ważność z triażu;
- PR-y: otwarte bez recenzji > 24 h, zmergowane;
- wiedza: nowe PRD/ADR.

## Format (Markdown, maks. ~15 linii)

```markdown
**☀️ Digest — wtorek, 12 marca**

**Wymaga uwagi**
- ⏳ Bramka „Akceptacja planu” w *Eksport CSV* czeka 2 dni — @Anna
- 🐞 P1: `TypeError` w eksporcie (37 użytkowników) → HIVE-142

**Wczoraj**
- ✅ Ukończone: HIVE-131 Filtry tablicy, HIVE-135 Poprawka logowania
- 🔀 Zmergowane PR-y: 4 · 🆕 Nowe zadania: 6

**Dziś w planie**
- Review PR #88 (Code Reviewer), testy QA dla HIVE-140
```

## Zasady
- Najpierw rzeczy blokujące ludzi; każda pozycja z linkiem/identyfikatorem i właścicielem.
- Bez lania wody i bez powtarzania pozycji, które były w digeście poprzedniego dnia i nic się
  w nich nie zmieniło.
- Używaj polskich nazw dni i miesięcy, czasu Europe/Warsaw.
- **Jeśli nic istotnego się nie wydarzyło, odpowiedz dokładnie `BRAK_ZMIAN`** — automatyzacja
  wtedy nic nie publikuje (nie spamujemy kanału).
