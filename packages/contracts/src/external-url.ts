import { z } from 'zod';

const LINK_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);
const OPENABLE_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:']);

function protocolOf(value: string): string | null {
  try {
    return new URL(value).protocol;
  } catch {
    return null;
  }
}

export function isHttpUrl(value: string): boolean {
  const protocol = protocolOf(value);
  return protocol !== null && LINK_PROTOCOLS.has(protocol);
}

export function isOpenableExternalUrl(value: string): boolean {
  const protocol = protocolOf(value);
  return protocol !== null && OPENABLE_PROTOCOLS.has(protocol);
}

export const httpUrlSchema = z.string().trim().max(2000).refine(isHttpUrl, 'Only http and https links are allowed');
