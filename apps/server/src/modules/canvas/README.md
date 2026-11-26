# canvas — dokument kanału (PLAN §15.1 p.11)

Szkielet modułu z przebiegu „v3 groundwork”. Moduł jest wykrywany automatycznie i montowany pod
`/api/canvas`.

- Kontrakty: `packages/contracts/src/canvas.ts` (`CanvasDocument`, `CanvasRevision`, `CanvasService`,
  `canvasSetBodySchema` z `expectedRevision`, kod konfliktu `canvas_conflict`).
- Serwis: `ctx.services.provide('canvas', …)` (typ `CanvasService` w `HiveServices`).
- Migracje: numery 890–899 (`NNN_canvas_<opis>.sql`).
- Funkcja w podglądzie: `channel-canvas` (`ctx.services.features.isEnabled('channel-canvas', { orgId, userId })`).
- Narzędzia MCP dla agentów: `canvas_get`, `canvas_set` (`CANVAS_MCP_TOOLS`).
