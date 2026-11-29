import { EMBEDDING_CHUNK_CHARS, EMBEDDING_CHUNK_OVERLAP } from '@hive/contracts';
import { markdownToText } from '../text.ts';

/**
 * Chunking of documents and memories before embedding.
 *
 * Bump CHUNKER_VERSION whenever the output of this file changes for the same input: it is part of
 * the index key, so every source is re-embedded in the background after a deploy.
 */
export const CHUNKER_VERSION = 1;

/** Upper bound of chunks per source (a 500 kB document would otherwise cost hundreds of chunks). */
export const MAX_CHUNKS_PER_SOURCE = 200;

export interface Chunk {
  index: number;
  /** plain text of the chunk (shown as the snippet of a semantic hit) */
  content: string;
  /** what is embedded (content with the document context: title, tags) — without the e5 prefix */
  embedText: string;
}

export interface ChunkOptions {
  maxChars?: number;
  overlap?: number;
  maxChunks?: number;
}

/** Split text into paragraphs, then sentences/words, so no piece is longer than `max`. */
function pieces(text: string, max: number): string[] {
  const out: string[] = [];
  for (const para of text.split(/\n\s*\n+/)) {
    const p = para
      .replace(/[ \t]+/g, ' ')
      .replace(/\s*\n\s*/g, '\n')
      .trim();
    if (!p) continue;
    if (p.length <= max) {
      out.push(p);
      continue;
    }
    // sentences (keep the terminator), then hard word wrap for very long sentences
    const sentences = p.match(/[^.!?…\n]+(?:[.!?…]+|\n|$)/g) ?? [p];
    for (const raw of sentences) {
      const s = raw.trim();
      if (!s) continue;
      if (s.length <= max) {
        out.push(s);
        continue;
      }
      let rest = s;
      while (rest.length > max) {
        let cut = rest.lastIndexOf(' ', max);
        if (cut < max * 0.5) cut = max;
        out.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
      }
      if (rest) out.push(rest);
    }
  }
  return out;
}

/** Last `overlap` characters of a chunk, starting at a word boundary. */
function tail(text: string, overlap: number): string {
  if (overlap <= 0 || text.length <= overlap) return overlap > 0 ? text : '';
  const slice = text.slice(text.length - overlap);
  const space = slice.indexOf(' ');
  return (space >= 0 && space < slice.length - 1 ? slice.slice(space + 1) : slice).trim();
}

/**
 * Pack text into chunks of at most `maxChars` characters (paragraph aware), each chunk starting
 * with the tail (`overlap` chars) of the previous one so a sentence split across chunks stays
 * findable.
 */
export function chunkText(text: string, opts: ChunkOptions = {}): string[] {
  const max = Math.max(100, opts.maxChars ?? EMBEDDING_CHUNK_CHARS);
  const overlap = Math.max(0, Math.min(Math.floor(max / 2), opts.overlap ?? EMBEDDING_CHUNK_OVERLAP));
  const maxChunks = Math.max(1, opts.maxChunks ?? MAX_CHUNKS_PER_SOURCE);
  const chunks: string[] = [];
  let current = '';
  for (const piece of pieces(text, max - overlap)) {
    if (!current) {
      current = piece;
      continue;
    }
    if (current.length + 2 + piece.length <= max) {
      current = `${current}\n\n${piece}`;
      continue;
    }
    chunks.push(current);
    if (chunks.length >= maxChunks) return chunks;
    const carry = tail(current, overlap);
    current = carry && carry.length + 1 + piece.length <= max ? `${carry} ${piece}` : piece;
  }
  if (current && chunks.length < maxChunks) chunks.push(current);
  return chunks;
}

/** Markdown → plain text, keeping paragraph breaks (markdownToText collapses all whitespace). */
export function markdownParagraphs(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, '\n\n')
    .split(/\n\s*\n+/)
    .map((p) => markdownToText(p))
    .filter(Boolean)
    .join('\n\n');
}

function context(title: string, tags: readonly string[]): string {
  const t = title.trim();
  const tagLine = tags.length ? `#${tags.join(' #')}` : '';
  return [t, tagLine].filter(Boolean).join('\n');
}

/**
 * Chunks of a knowledge document. The body is converted from markdown to text; every chunk is
 * embedded together with the title and tags (short docs: one chunk with title + body). A document
 * without a body still gets one chunk (its title), so it can be found by meaning.
 */
export function chunkDocument(doc: { title: string; body: string; tags: readonly string[] }, opts: ChunkOptions = {}): Chunk[] {
  const ctx = context(doc.title, doc.tags);
  const max = opts.maxChars ?? EMBEDDING_CHUNK_CHARS;
  // leave room for the context in the embedded text (the model truncates at 512 tokens)
  const bodyMax = Math.max(200, max - Math.min(ctx.length, 300));
  const body = markdownParagraphs(doc.body);
  const parts = body.trim() ? chunkText(body, { ...opts, maxChars: bodyMax }) : [];
  if (parts.length === 0) return [{ index: 0, content: doc.title.trim(), embedText: ctx || doc.title.trim() }];
  return parts.map((content, index) => ({ index, content, embedText: ctx ? `${ctx}\n\n${content}` : content }));
}

/** Chunks of a memory entry (usually one; long entries are split like documents). */
export function chunkMemory(memory: { content: string; tags: readonly string[] }, opts: ChunkOptions = {}): Chunk[] {
  const tagLine = memory.tags.length ? `#${memory.tags.join(' #')}` : '';
  const parts = chunkText(memory.content, opts);
  return parts.map((content, index) => ({ index, content, embedText: tagLine ? `${content}\n${tagLine}` : content }));
}
