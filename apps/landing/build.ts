/**
 * Builds the Hive5 landing page.
 *   node apps/landing/build.ts            -> apps/landing/dist (Worker static assets: index.html, _headers, install.sh, runner.sh, img/, video/)
 *   node apps/landing/build.ts --preview <file>  -> one self-contained fragment (no <html>/<head> wrapper) for previews
 * src/page.html holds the content; placeholders: {{hero:media}}/{{hero:css}}/{{hero:js}} (src/hero-video.*), {{icon:<logo key from apps/web/src/modules/marketplace/logos/data.ts>}}, {{glyph:<name>}}, {{asset:bee}}.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOGOS } from '../web/src/modules/marketplace/logos/data.ts';

const root = dirname(fileURLToPath(import.meta.url));
const icons: Record<string, { title: string; viewBox: string; paths: { d: string }[] }> = LOGOS;

const cell = (inner: string) =>
  `<svg viewBox="0 0 40 44" aria-hidden="true"><path d="M20 2l18 13-6.9 21H8.9L2 15z" fill="var(--comb)" stroke="var(--honey)" stroke-width="1.5" stroke-linejoin="round"/><g transform="translate(11 11)" fill="none" stroke="var(--fg)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${inner}</g></svg>`;
const glyphs: Record<string, string> = {
  chat: cell('<path d="M17 11a1.5 1.5 0 0 1-1.5 1.5H6L3 15.5V3.5A1.5 1.5 0 0 1 4.5 2h11A1.5 1.5 0 0 1 17 3.5z"/>'),
  market: cell('<path d="M2 6l1.5-4h11L16 6"/><path d="M2 6h14v2.5a2.3 2.3 0 0 1-4.6 0 2.3 2.3 0 0 1-4.6 0A2.3 2.3 0 0 1 2 8.5z"/><path d="M3.5 11v5h11v-5"/>'),
  flow: cell('<circle cx="4" cy="4" r="2.2"/><circle cx="14" cy="14" r="2.2"/><path d="M4 6.2V9a3 3 0 0 0 3 3h4.8"/><path d="M11 2.5l2.5 1.5L11 5.5"/>'),
  board: cell('<rect x="1.5" y="2" width="4" height="13" rx="1"/><rect x="7" y="2" width="4" height="8" rx="1"/><rect x="12.5" y="2" width="4" height="10.5" rx="1"/>'),
  brain: cell(
    '<path d="M9 2.5a3 3 0 0 0-5.6 1.3A3 3 0 0 0 2 9.2a3 3 0 0 0 2.4 4.6A3 3 0 0 0 9 15z"/><path d="M9 2.5a3 3 0 0 1 5.6 1.3A3 3 0 0 1 16 9.2a3 3 0 0 1-2.4 4.6A3 3 0 0 1 9 15z"/><path d="M9 2.5V15"/>',
  ),
  dash: cell(
    '<rect x="1.5" y="1.5" width="6" height="7" rx="1"/><rect x="10.5" y="1.5" width="6" height="4" rx="1"/><rect x="10.5" y="8.5" width="6" height="8" rx="1"/><rect x="1.5" y="11.5" width="6" height="5" rx="1"/>',
  ),
};

const part = (f: string) => (existsSync(join(root, 'src', f)) ? readFileSync(join(root, 'src', f), 'utf8') : '');
const MIME: Record<string, string> = { webp: 'image/webp', svg: 'image/svg+xml', png: 'image/png' };
/** Preview fragments have no file server next to them, so img/* references become data URIs. */
const inlineImages = (html: string) =>
  html.replace(/(["'(])img\/([\w./-]+\.(webp|svg|png))/g, (_, q: string, f: string, ext: string) => `${q}data:${MIME[ext]};base64,${readFileSync(join(root, 'public/img', f)).toString('base64')}`);

function render(): string {
  const bee = `data:image/svg+xml;base64,${readFileSync(join(root, 'src/bee.svg')).toString('base64')}`;
  return readFileSync(join(root, 'src/page.html'), 'utf8')
    .replace('{{hero:css}}', () => part('hero-video.css'))
    .replace('{{hero:js}}', () => part('hero-video.js'))
    .replace('{{hero:media}}', () => part('hero-video.html'))
    .replace(/\{\{icon:([a-z]+)\}\}/g, (_, k: string) => {
      const i = icons[k];
      if (!i) throw new Error(`unknown icon ${k}`);
      return `<svg viewBox="${i.viewBox}" role="img" aria-label="${i.title}">${i.paths.map((p) => `<path d="${p.d}"/>`).join('')}</svg>`;
    })
    .replace(/\{\{glyph:([a-z]+)\}\}/g, (_, k: string) => {
      const g = glyphs[k];
      if (!g) throw new Error(`unknown glyph ${k}`);
      return g;
    })
    .replace(/\{\{asset:bee\}\}/g, bee);
}

const DESCRIPTION = 'Hive5: team chat, AI agents with roles and skills, workflows with approval gates, a kanban synced with Linear and shared company knowledge. An app for macOS.';

/**
 * Link previews (X, Slack, LinkedIn, iMessage; PLQ-508). One English card: Polish is a JS translation
 * on the same URL, so crawlers only ever see the English page. Crawlers need absolute URLs.
 * The image is rendered by og/render.mjs (1200x630 JPEG, public/img/og.jpg).
 */
const SITE = 'https://hive5.run/';
const OG_IMAGE_ALT = 'The Hive5 logo and the line People and AI agents in one hive, over a felt beehive and bees on a night meadow.';
const OPEN_GRAPH = [
  '<meta property="og:type" content="website">',
  '<meta property="og:site_name" content="Hive5">',
  '<meta property="og:title" content="Hive5">',
  `<meta property="og:description" content="${DESCRIPTION}">`,
  `<meta property="og:url" content="${SITE}">`,
  '<meta property="og:locale" content="en_US">',
  `<meta property="og:image" content="${SITE}img/og.jpg">`,
  `<meta property="og:image:secure_url" content="${SITE}img/og.jpg">`,
  '<meta property="og:image:type" content="image/jpeg">',
  '<meta property="og:image:width" content="1200">',
  '<meta property="og:image:height" content="630">',
  `<meta property="og:image:alt" content="${OG_IMAGE_ALT}">`,
  '<meta name="twitter:card" content="summary_large_image">',
  '<meta name="twitter:title" content="Hive5">',
  `<meta name="twitter:description" content="${DESCRIPTION}">`,
  `<meta name="twitter:image" content="${SITE}img/og.jpg">`,
  `<meta name="twitter:image:alt" content="${OG_IMAGE_ALT}">`,
];

function page(body: string): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    `<meta name="description" content="${DESCRIPTION}">`,
    ...OPEN_GRAPH,
    '<meta name="theme-color" content="#0c0e13">',
    '<link rel="icon" type="image/svg+xml" href="/favicon.svg">',
    '<style>:root{padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0}img{max-width:100%}[hidden]{display:none!important}</style>',
    body.slice(0, body.indexOf('<header')).trim(), // <title>, fonts and <style> from src/page.html
    '</head>',
    '<body>',
    body.slice(body.indexOf('<header')).trim(),
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

const args = process.argv.slice(2);
const html = render();
if (args[0] === '--preview') {
  writeFileSync(args[1]!, inlineImages(html));
  console.log(`preview -> ${args[1]}`);
} else {
  const dist = join(root, 'dist');
  mkdirSync(dist, { recursive: true });
  const full = page(html);
  writeFileSync(join(dist, 'index.html'), full);
  for (const f of ['favicon.svg', '_headers', 'install.sh', 'runner.sh']) copyFileSync(join(root, 'public', f), join(dist, f));
  cpSync(join(root, 'public/img'), join(dist, 'img'), { recursive: true });
  cpSync(join(root, 'public/video'), join(dist, 'video'), { recursive: true }); // hero loop, rendered by video/render.mjs
  console.log(`built -> ${join(dist, 'index.html')}`);
}
