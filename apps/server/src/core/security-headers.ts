import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';

const HSTS_ONE_YEAR = 'max-age=31536000';
const INLINE_SCRIPT_RE = /<script>([\s\S]*?)<\/script>/g;

function inlineScriptHashes(indexHtml: string): string[] {
  return [...indexHtml.matchAll(INLINE_SCRIPT_RE)].map(([, code = '']) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`);
}

export function webContentSecurityPolicy(indexHtml: string): string {
  return [
    "default-src 'self'",
    ["script-src 'self'", ...inlineScriptHashes(indexHtml)].join(' '),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://*.googleusercontent.com",
    "media-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function addSecurityHeaders(app: FastifyInstance, opts: { indexHtmlPath: string; https: boolean }): void {
  const indexHtml = existsSync(opts.indexHtmlPath) ? readFileSync(opts.indexHtmlPath, 'utf8') : '';
  const headers = {
    'content-security-policy': webContentSecurityPolicy(indexHtml),
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'same-origin',
    ...(opts.https ? { 'strict-transport-security': HSTS_ONE_YEAR } : {}),
  };
  app.addHook('onRequest', async (_req, reply) => {
    reply.headers(headers);
  });
}
