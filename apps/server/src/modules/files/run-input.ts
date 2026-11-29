import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isInlineImage, sanitizeAttachmentName, type Attachment, type Id, type PrepareRunInputOptions, type RunInput, type RunInputFile, type RunInputImage } from '@hive/contracts';
import { formatBytes } from './store.ts';
import { isTextMime, looksLikeText } from './sniff.ts';

/**
 * Turning chat attachments into agent run input (PLAN §3/§4, HIVE5-CORE §6.2):
 *
 * - text files (≤ TEXT_INLINE_MAX_BYTES each, ≤ TEXT_INLINE_TOTAL_BYTES together) are inlined
 *   into the prompt in fenced blocks;
 * - images that pass `isInlineImage` become image input when the provider supports it;
 * - everything else (and whatever did not fit) is written into the run's workspace at
 *   `.hive/attachments/<runId>/<name>` and listed in the prompt with its relative path.
 */

export const TEXT_INLINE_MAX_BYTES = 100 * 1024;
export const TEXT_INLINE_TOTAL_BYTES = 256 * 1024;
export const RUN_ATTACHMENTS_DIR = '.hive/attachments';

export type { PrepareRunInputOptions, RunInput, RunInputFile, RunInputImage };

export type AttachmentReader = (id: Id) => Promise<{ data: Uint8Array } | null>;

export async function prepareRunInput(read: AttachmentReader, opts: PrepareRunInputOptions): Promise<RunInput> {
  const out: RunInput = { promptSuffix: '', inlined: [], images: [], files: [], skipped: [], deferred: [] };
  const skip = new Set(opts.skipIds ?? []);
  const texts: { a: Attachment; text: string; truncated: boolean }[] = [];
  let textBudget = TEXT_INLINE_TOTAL_BYTES;
  const usedNames = new Set<string>();
  const dir = opts.workspaceDir ? resolve(opts.workspaceDir, RUN_ATTACHMENTS_DIR, safeSegment(opts.runId)) : null;

  for (const a of opts.attachments) {
    if (skip.has(a.id)) continue;
    const blob = await read(a.id);
    if (!blob) {
      out.skipped.push({ id: a.id, name: a.name, reason: 'not_found' });
      continue;
    }
    const data = blob.data;
    if (opts.inlineText !== false && isInlinableText(a, data) && data.byteLength <= textBudget) {
      const cut = Math.min(data.byteLength, TEXT_INLINE_MAX_BYTES);
      texts.push({ a, text: decodeText(data.subarray(0, cut)), truncated: cut < data.byteLength });
      textBudget -= cut;
      out.inlined.push(a.id);
      continue;
    }
    if (opts.textOnly) {
      out.deferred.push({ id: a.id, name: a.name });
      continue;
    }
    if (opts.supportsImages && isInlineImage({ mimeType: a.mimeType, size: data.byteLength })) {
      out.images.push({ id: a.id, name: a.name, mediaType: a.mimeType, dataBase64: Buffer.from(data).toString('base64') });
      continue;
    }
    if (!dir || !opts.workspaceDir) {
      out.skipped.push({ id: a.id, name: a.name, reason: 'no_workspace' });
      continue;
    }
    const name = uniqueName(sanitizeAttachmentName(a.name), usedNames);
    const path = join(dir, name);
    if (!isInside(dir, path)) throw new Error('attachment path escapes the workspace');
    await mkdir(dir, { recursive: true });
    await writeFile(path, data, { mode: 0o600 });
    out.files.push({ id: a.id, name: a.name, mimeType: a.mimeType, size: data.byteLength, path, relativePath: relative(resolve(opts.workspaceDir), path).split(sep).join('/') });
  }

  out.promptSuffix = renderRunInputPrompt(texts, out);
  return out;
}

function isInlinableText(a: Attachment, data: Uint8Array): boolean {
  if (!isTextMime(a.mimeType)) return false;
  return looksLikeText(data.subarray(0, 64 * 1024));
}

function decodeText(b: Uint8Array): string {
  // a cut in the middle of a multi-byte character becomes U+FFFD (non-fatal decoder)
  return new TextDecoder('utf-8').decode(b).replace(/^\uFEFF/, '');
}

/** Fence longer than any backtick run inside the content. */
export function fenceFor(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(longest + 1);
}

const LANG_BY_MIME: Record<string, string> = {
  'application/json': 'json',
  'application/x-ndjson': 'json',
  'application/yaml': 'yaml',
  'application/toml': 'toml',
  'application/xml': 'xml',
  'application/sql': 'sql',
  'text/markdown': 'markdown',
  'text/csv': 'csv',
  'text/html': 'html',
  'text/css': 'css',
  'text/javascript': 'javascript',
  'text/x-typescript': 'typescript',
  'text/x-python': 'python',
  'text/x-ruby': 'ruby',
  'text/x-go': 'go',
  'text/x-rust': 'rust',
  'text/x-java': 'java',
  'text/x-shellscript': 'sh',
  'text/x-diff': 'diff',
  'image/svg+xml': 'xml',
};

export function renderRunInputPrompt(
  texts: { a: Attachment; text: string; truncated: boolean }[],
  input: Pick<RunInput, 'images' | 'files' | 'skipped'> & { deferred?: RunInput['deferred'] },
): string {
  const deferred = input.deferred ?? [];
  if (!texts.length && !input.images.length && !input.files.length && !input.skipped.length && !deferred.length) return '';
  const lines: string[] = ['## Załączniki'];
  for (const { a, text, truncated } of texts) {
    const fence = fenceFor(text);
    lines.push('', `### ${a.name} (${a.mimeType}, ${formatBytes(a.size)})`, `${fence}${LANG_BY_MIME[a.mimeType] ?? 'text'}`, text, fence);
    if (truncated) lines.push(`_(obcięto do pierwszych ${formatBytes(TEXT_INLINE_MAX_BYTES)})_`);
  }
  if (input.images.length) lines.push('', `Obrazy dołączone do wiadomości: ${input.images.map((i) => i.name).join(', ')}.`);
  if (input.files.length) {
    lines.push('', 'Pliki zapisane w workspace (przeczytaj je narzędziami, jeśli są potrzebne):');
    for (const f of input.files) lines.push(`- \`${f.relativePath}\` (${f.mimeType}, ${formatBytes(f.size)})`);
  }
  if (deferred.length) lines.push('', `Pozostałe załączniki tej wiadomości: ${deferred.map((d) => d.name).join(', ')}.`);
  if (input.skipped.length) lines.push('', `Niedostępne załączniki: ${input.skipped.map((s) => s.name).join(', ')}.`);
  return lines.join('\n');
}

function uniqueName(name: string, used: Set<string>): string {
  let candidate = name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 2; used.has(candidate.toLowerCase()); i++) candidate = `${stem} (${i})${ext}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

function safeSegment(s: string): string {
  const v = s.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
  return v || 'run';
}

function isInside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}
