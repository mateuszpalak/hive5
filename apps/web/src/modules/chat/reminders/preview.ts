import { stripMarkup } from '../mentions';

/** One-line plain preview of a message body (mentions as @Name, no markdown noise). */
export function previewOf(body: string, max = 200): string {
  const plain = stripMarkup(body)
    .replace(/```[\s\S]*?```/g, '[kod]')
    .replace(/[*_~`>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}
