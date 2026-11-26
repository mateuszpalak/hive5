# Server module: `files`

Przechowywanie plików przesyłanych do Hive5 (na razie załączniki czatu). Serwis `files`
(`types.ts`, declaration merging `HiveServices.files`), endpoint `GET /api/files/limits`.

- **BlobStore** (`store.ts`): `<HIVE_DATA_DIR>/files/blobs/<przestrzeń>/<aa>/<sha256>` — zapis
  strumieniowy z liczeniem SHA-256 i limitem rozmiaru (413 `file_too_large`, częściowy plik usuwany),
  atomowy `rename` z `tmp/`, deduplikacja treści per przestrzeń (ponowny zapis odświeża mtime),
  `remove(…, { minAgeMs })` chroni świeżo zdeduplikowane pliki, `list()` do GC, `cleanTmp()` co godzinę.
  Ścieżki budowane wyłącznie z walidowanej przestrzeni (`^[a-z][a-z0-9-]{0,31}$`) i skrótu hex —
  nazwy plików nigdy nie trafiają do systemu plików (brak path traversal).
- **Wykrywanie typu** (`sniff.ts`): sygnatury (PNG/JPEG/GIF/WEBP/AVIF/HEIC/PDF/ZIP→DOCX/XLSX/PPTX/ODF,
  archiwa, audio/wideo, ELF/EXE …), tekst rozpoznawany po UTF-8 (typ z rozszerzenia, nigdy `text/html`
  z `.txt`), wymiary obrazów z nagłówków. Typ zadeklarowany przez klienta jest ignorowany.
- **Miniatury**: `sharp` (opcjonalny, ładowany dynamicznie) — WEBP ≤ 480 px, obrót wg EXIF, limit
  100 Mpx (bomby dekompresyjne); wymiary z uwzględnieniem orientacji. Bez `sharp` upload działa,
  tylko bez podglądów.
- **Podpisane URL-e** (`signing.ts`): `?exp&sig`, HMAC-SHA256 z kluczem wyprowadzonym z
  `SESSION_SECRET` (separacja domen), TTL 10 s – 24 h (`HIVE_ATTACHMENT_URL_TTL_S`, domyślnie 300 s).
- **Wejście runów agentów** (`run-input.ts`, `prepareRunInput`): pliki tekstowe wklejane do promptu
  (≤ 100 KB/plik, 256 KB łącznie, bezpieczne płotki ```), obrazy (`isInlineImage`) jako bloki obrazowe
  gdy provider je obsługuje, pozostałe zapisywane do `<workspace>/.hive/attachments/<runId>/<nazwa>`
  (nazwy sanityzowane, unikalne) i wypisywane w prompcie; `textOnly` (czat) zostawia resztę w
  `deferred`. Bajty czytane przez `chat.readAttachment`. `toRunAttachments()` daje
  `RunnerJob.attachments` z podpisanymi URL-ami (1 h) dla runnerów urządzeń.

Konfiguracja: `HIVE_ATTACHMENT_MAX_BYTES` (domyślnie 25 MiB, maks. 1 GiB),
`HIVE_ATTACHMENT_URL_TTL_S`.

Testy: `sniff.test.ts`, `files.test.ts` (store, podpisy, limity, wejście runów).

## Do zrobienia poza modułem
- `FilesService` → `packages/contracts/src/services.ts`; `files` w `HiveConfig`.
- `sharp` jest dostępny tylko jako zależność przechodnia `@huggingface/transformers` — dopisać do
  `apps/server/package.json`.
- Moduł agentów: wywołać `files.prepareRunInput({ attachments, workspaceDir, runId, supportsImages: true,
  skipIds: context.inlinedAttachmentIds })` w `ServerRunner`/`CoreRunner` i
  `files.toRunAttachments()` przy wysyłce `RunnerJob` do urządzeń.
