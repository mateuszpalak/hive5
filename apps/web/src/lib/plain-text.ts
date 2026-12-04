/**
 * Markdown (and chat mention markup) → one line of plain text for previews. The one copy lives in
 * `@hive/contracts` (D71: the server cuts the chat sidebar preview with it too).
 */
export { markdownToPlain } from '@hive/contracts';
