# web: canvas — dokument kanału (PLAN §15.1 p.11)

Funkcja w podglądzie `channel-canvas` (`useFeature`). Serwer: `apps/server/src/modules/canvas`.

- `ChannelCanvas.tsx` — podgląd markdown, edytor z podglądem na żywo (Edytor / Podgląd / Obok siebie,
  Ctrl+S, Esc), zapis z `expectedRevision`, baner „w międzyczasie zapisano wersję N” (pokaż zmiany,
  połącz teraz), okno konfliktu (`ConflictDialog.tsx`: Zachowaj moją / Weź ich wersję / Połącz
  ręcznie — łączenie trójstronne ze znacznikami `<<<<<<<`), historia (`HistoryView.tsx`: różnice
  z poprzednią wersją, podgląd, przywracanie), „Opublikuj do wiedzy” (`PublishDialog.tsx`).
- `ChannelCanvasDock.tsx` — `ChannelCanvasButton` (przycisk w nagłówku kanału) i `ChannelCanvasDock`
  (panel boczny, na telefonie pełny ekran), strona `/canvas/$channelId`. Eksport w `index.ts`.
- `merge.ts` — różnice linii (`diff`, BSD-3-Clause) i łączenie trójstronne; `Realtime.tsx` —
  `canvas.updated` aktualizuje wczytane dokumenty.
- Testy: `canvas.test.tsx`.
