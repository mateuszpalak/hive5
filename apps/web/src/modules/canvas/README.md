# web: canvas, the channel document (PLAN §15.1 p.11)

Preview feature `channel-canvas` (`useFeature`). Server: `apps/server/src/modules/canvas`.

- `ChannelCanvas.tsx`: markdown preview, an editor with a live preview (Editor / Preview / Side by side,
  Ctrl+S, Esc), saving with `expectedRevision`, the banner "version N was saved in the meantime" (show changes,
  merge now), the conflict dialog (`ConflictDialog.tsx`: Keep mine / Take theirs / Merge
  manually: a three-way merge with `<<<<<<<` markers), history (`HistoryView.tsx`: diffs
  against the previous version, preview, restore), "Publish to knowledge" (`PublishDialog.tsx`).
- `ChannelCanvasDock.tsx`: `useChannelDocument` (the row in the channel's "…" menu, D216) and `ChannelCanvasDock`
  (a side panel, full screen on a phone), the page `/canvas/$channelId`. Exports in `index.ts`.
- `merge.ts`: line diffs (`diff`, BSD-3-Clause) and three-way merging; `Realtime.tsx`:
  `canvas.updated` updates loaded documents.
- Tests: `canvas.test.tsx`.
