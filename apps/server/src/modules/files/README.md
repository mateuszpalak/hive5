# Server module: `files`

Storage of files uploaded to Hive5 (for now chat attachments). The `files` service
(`types.ts`, declaration merging `HiveServices.files`), endpoint `GET /api/files/limits`.

- **BlobStore** (`store.ts`): `<HIVE_DATA_DIR>/files/blobs/<space>/<aa>/<sha256>`: streaming
  writes with SHA-256 hashing and a size limit (413 `file_too_large`, the partial file is removed),
  atomic `rename` from `tmp/`, content deduplication per space (writing again refreshes the mtime),
  `remove(…, { minAgeMs })` protects freshly deduplicated files, `list()` for GC, `cleanTmp()` every hour.
  Paths are built only from a validated space (`^[a-z][a-z0-9-]{0,31}$`) and a hex hash:
  file names never reach the file system (no path traversal).
- **Type detection** (`sniff.ts`): signatures (PNG/JPEG/GIF/WEBP/AVIF/HEIC/PDF/ZIP→DOCX/XLSX/PPTX/ODF,
  archives, audio/video, ELF/EXE …), text recognized by UTF-8 (type from the extension, never `text/html`
  from `.txt`), image dimensions from the headers. The type declared by the client is ignored.
- **Thumbnails**: `sharp` (optional, loaded dynamically): WEBP ≤ 480 px, rotation by EXIF, a limit of
  100 Mpx (decompression bombs); dimensions take the orientation into account. Without `sharp` uploads work,
  just without previews.
- **Signed URLs** (`signing.ts`): `?exp&sig`, HMAC-SHA256 with a key derived from
  `SESSION_SECRET` (domain separation), TTL 10 s – 24 h (`HIVE_ATTACHMENT_URL_TTL_S`, default 300 s).
- **Agent run input** (`run-input.ts`, `prepareRunInput`): text files pasted into the prompt
  (≤ 100 KB/file, 256 KB in total, safe ``` fences), images (`isInlineImage`) as image blocks
  when the provider supports them, the rest written to `<workspace>/.hive/attachments/<runId>/<name>`
  (sanitized, unique names) and listed in the prompt; `textOnly` (chat) leaves the rest in
  `deferred`. Bytes are read through `chat.readAttachment`. `toRunAttachments()` gives
  `RunnerJob.attachments` with signed URLs (1 h) for device runners.

Configuration: `HIVE_ATTACHMENT_MAX_BYTES` (default 25 MiB, max. 1 GiB),
`HIVE_ATTACHMENT_URL_TTL_S`.

Tests: `sniff.test.ts`, `files.test.ts` (store, signatures, limits, run input).

## To do outside the module
- `FilesService` → `packages/contracts/src/attachments.ts`; `files` in `HiveConfig`.
- `sharp` is available only as a transitive dependency of `@huggingface/transformers`: add it to
  `apps/server/package.json`.
- Agents module: call `files.prepareRunInput({ attachments, workspaceDir, runId, supportsImages: true,
  skipIds: context.inlinedAttachmentIds })` in `ServerRunner`/`CoreRunner` and
  `files.toRunAttachments()` when sending a `RunnerJob` to devices.
