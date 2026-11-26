# canvas — dokument kanału (PLAN §15.1 p.11)

Jeden dokument markdown na kanał (publiczny lub prywatny, bez DM) z historią wersji, przywracaniem,
wykrywaniem konfliktów zapisu, aktualizacją na żywo, narzędziami dla agentów i publikacją do wiedzy.
Funkcja w podglądzie `channel-canvas`: flaga organizacji (`features.isOrgEnabled`) blokuje API
(403 `feature_disabled`), przełącznik użytkownika ukrywa UI.

## Model

- `canvas_documents` — jeden wiersz na kanał (tworzony leniwie przy pierwszym odczycie), `revision`
  0 = pusty, każdy udany zapis +1. `published_doc_id` = dokument wiedzy z ostatniej publikacji.
- `canvas_revisions` — niezmienne wersje (treść, tytuł, autor, `restored_from`). Trzymamy ostatnie
  500 wersji na dokument.
- Migracje: numery 890–899 (`890_canvas_init.sql`).

## Zapis i konflikty

Każdy zapis podaje `expectedRevision` — wersję, od której zaczęła się edycja. Serwer blokuje wiersz
(`SELECT … FOR UPDATE`); inna wersja = konflikt: HTTP 409 `canvas_conflict` z
`details: CanvasConflictDetails` (`expectedRevision`, `current`). Zapis bez zmian nie tworzy wersji.
`append` (dopisanie na końcu albo na końcu sekcji o nagłówku) nie wymaga wersji — jest atomowe.
Przywrócenie = zapis treści starej wersji jako nowej (`restoredFrom`). Limit 256 KB (413
`canvas_too_large`). Każdy zapis emituje `canvas.updated` (członkowie kanału + temat
`channel:<id>` dla kanałów publicznych) i trafia do audytu (`canvas.update|append|restore|publish`).

## REST (`/api/canvas`, członek organizacji; dostęp jak do kanału w czacie)

| metoda i ścieżka | body / query | odpowiedź |
|---|---|---|
| `GET /channels/:channelId` | | `{ canvas, canWrite }` |
| `PUT /channels/:channelId` | `{ body, title?, expectedRevision }` | `{ canvas }` · 409 `canvas_conflict` |
| `POST /channels/:channelId/append` | `{ text, section? }` | `{ canvas }` |
| `GET /channels/:channelId/revisions` | `?before&limit` | `{ revisions: CanvasRevisionSummary[] }` |
| `GET /channels/:channelId/revisions/:revision` | | `{ revision }` |
| `POST /channels/:channelId/restore` | `{ revision, expectedRevision }` | `{ canvas }` · 409 |
| `POST /channels/:channelId/publish` | `{ scope?: org\|project, title? }` | `{ canvas, doc }` — „Opublikuj do wiedzy” |

Publikacja tworzy notatkę w wiedzy (zakres: projekt kanału, inaczej organizacja; tagi `canvas`,
`kanał-<nazwa>`), a kolejne publikacje aktualizują ten sam dokument (nowa wersja w wiedzy).

## Serwis `canvas` (`CanvasService` + rozszerzenia w `types.ts`)

`get`, `set` (z kontraktu), `append`, `restore`, `listRevisions`, `getRevision`, `agentTools`.
Szablony kanałów (marketplace) zapisują dokument startowy przez `set(…, expectedRevision: 0)`.

## Narzędzia agentów

`services.canvas.agentTools({ orgId, agentId, actingUserId, channelId })` zwraca `canvas_get`,
`canvas_set` (z `expectedRevision`; konflikt = wynik z błędem i aktualną treścią) i `canvas_append`
(`section` opcjonalnie). Dostęp = dostęp osoby, w imieniu której działa agent; zapisy są
podpisane agentem. Moduł agentów dołącza je do zestawu narzędzi przebiegu (zob. `agents/runner.ts`,
`#buildRunTools`).
