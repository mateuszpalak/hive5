import { createHash } from 'node:crypto';
import type { OutgoingHttpHeaders } from 'node:http';
import { renderServerMessage, sm, type ServerLocale, type ServerMessage } from '@hive/contracts';

export const ENTER_PATH = '/.hive5/open';

const STYLE = 'body{font:15px/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto;padding:0 1.5rem;color-scheme:light dark}';
const ENTER_SCRIPT = `const ticket=location.hash.slice(1);history.replaceState(null,"",location.pathname);
const failed=()=>{document.getElementById("wait").hidden=true;document.getElementById("failed").hidden=false};
if(ticket)fetch(location.pathname,{method:"POST",headers:{"content-type":"text/plain"},body:ticket}).then((r)=>r.ok?location.replace("/"):failed(),failed);else failed();`;

const sha256 = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

export const OWN_PAGE_HEADERS: OutgoingHttpHeaders = {
  'cache-control': 'no-store',
  'content-security-policy': `default-src 'none'; script-src ${sha256(ENTER_SCRIPT)}; style-src ${sha256(STYLE)}; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  'content-type': 'text/html; charset=utf-8',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'origin-agent-cluster': '?1',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'x-robots-tag': 'noindex',
};

export function localeOfBrowser(acceptLanguage: string | undefined): ServerLocale {
  return /^\s*pl\b/i.test(acceptLanguage ?? '') ? 'pl' : 'en';
}

function page(locale: ServerLocale, body: string): string {
  const title = renderServerMessage(locale, sm('previewPageTitle'));
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>${STYLE}</style></head><body>${body}</body></html>`;
}

export function messagePage(locale: ServerLocale, message: ServerMessage): string {
  return page(locale, `<p>${renderServerMessage(locale, message)}</p>`);
}

export function enterPage(locale: ServerLocale): string {
  const text = (message: ServerMessage) => renderServerMessage(locale, message);
  return page(locale, `<p id="wait">${text(sm('previewPageOpening'))}</p><p id="failed" hidden>${text(sm('previewPageNoAccess'))}</p><script>${ENTER_SCRIPT}</script>`);
}
