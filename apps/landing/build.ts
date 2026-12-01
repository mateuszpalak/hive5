/**
 * Builds the Hive5 landing page.
 *   node apps/landing/build.ts            -> apps/landing/dist (Worker static assets: index.html (English), pl/index.html (Polish),
 *                                            robots.txt, sitemap.xml, site.webmanifest, icons, _headers, install.sh, runner.sh, server.sh, compose.yml, img/, video/, fonts/)
 *   node apps/landing/build.ts --preview <file>  -> one self-contained English fragment (no <html>/<head> wrapper) for previews
 * src/page.html holds the content (English); placeholders: {{hero:media}}/{{hero:css}}/{{hero:js}} (src/hero-video.*), {{icon:<logo key from apps/web/src/modules/marketplace/logos/data.ts>}}, {{glyph:<name>}}, {{asset:bee}}, {{lang:switch}}.
 * The Polish page is prerendered from it with src/i18n/pl.ts (data-i18n / data-i18n-aria), so both languages are plain HTML for crawlers (PLQ-509).
 */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOGOS } from '../web/src/modules/marketplace/logos/data.ts';
import { PL } from './src/i18n/pl.ts';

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
/** The latin web fonts for preview fragments (the page itself loads them with the `webfonts` script in src/page.html). */
const PREVIEW_FONTS: [string, string, string][] = [
  ['Bricolage Grotesque', 'bricolage-grotesque-v9-latin.woff2', '200 800'],
  ['Instrument Sans', 'instrument-sans-v4-latin.woff2', '400 700'],
  ['JetBrains Mono', 'jetbrains-mono-v24-latin.woff2', '400 500'],
];
/**
 * Preview fragments have no file server next to them, so img/* references become data URIs, the preloads go and the
 * font script is replaced by @font-face rules with the latin files inlined.
 */
const inlineImages = (html: string) =>
  html
    .replace(/<link rel="preload"[^>]*>\n?/g, '')
    .replace(
      /<script id="webfonts">[\s\S]*?<\/script>/,
      () =>
        `<style>${PREVIEW_FONTS.map(([family, file, weight]) => `@font-face{font-family:"${family}";font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${readFileSync(join(root, 'public/fonts', file)).toString('base64')}) format("woff2")}`).join('')}</style>`,
    )
    .replace(/(["'(])\/?img\/([\w./-]+\.(webp|svg|png))/g, (_, q: string, f: string, ext: string) => `${q}data:${MIME[ext]};base64,${readFileSync(join(root, 'public/img', f)).toString('base64')}`);

type Lang = 'en' | 'pl';
const ORIGIN = 'https://hive5.run';
const HOME: Record<Lang, string> = { en: '/', pl: '/pl/' };

/** Search result title and snippet per language (title about 60 characters, description up to about 160). */
const SEO: Record<Lang, { title: string; description: string }> = {
  en: {
    title: 'AI agents for teams: a Claude Code team workspace | Hive5',
    description: 'Hive5 is an open source workspace for people and AI agents: team chat, Claude Code agents with roles and skills, workflows with approval gates, a Linear kanban.',
  },
  pl: {
    title: 'Agenty AI dla zespołów: Claude Code dla całego zespołu | Hive5',
    description: 'Hive5 (open source) łączy ludzi i agenty AI: czat zespołu, agenty Claude Code z rolami i skillami, workflow z bramkami akceptacji, kanban z Linearem.',
  },
};

/** The language switch: links (crawlable, one URL per language), the current one marked. */
const langSwitch = (lang: Lang) =>
  (['pl', 'en'] as const)
    .map((l) => `<a href="${HOME[l]}" hreflang="${l}" lang="${l}" title="${l === 'pl' ? 'Polski' : 'English'}"${l === lang ? ' aria-current="page"' : ''}>${l.toUpperCase()}</a>`)
    .join('');

function render(lang: Lang = 'en'): string {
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
    .replace(/\{\{asset:bee\}\}/g, bee)
    .replace('{{lang:switch}}', () => langSwitch(lang));
}

/** Index of the `</tag>` that closes the element whose opening tag ends at `from` (same-name nesting counted). */
function closingTag(html: string, tag: string, from: number): number {
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
  re.lastIndex = from;
  let depth = 1;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return m.index;
  }
  throw new Error(`unclosed <${tag}> at ${from}`);
}

/** Prerenders a translation: the inner HTML of every data-i18n element, the aria-label of every data-i18n-aria element. */
function translate(html: string, dict: Record<string, string>): string {
  const missing = new Set<string>();
  const open = /<([a-z][a-z0-9]*)\b[^>]*\sdata-i18n="([^"]+)"[^>]*>/gi;
  let out = '';
  let at = 0;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const [tag, name, key] = m as unknown as [string, string, string];
    const start = m.index + tag.length;
    const end = closingTag(html, name, start);
    const value = dict[key];
    if (value == null) missing.add(key);
    out += html.slice(at, start) + (value ?? html.slice(start, end));
    at = end;
    open.lastIndex = end;
  }
  out += html.slice(at);
  out = out.replace(/<[a-z][a-z0-9]*\b[^>]*\sdata-i18n-aria="([^"]+)"[^>]*>/gi, (tag, key: string) => {
    const value = dict[key];
    if (value == null) missing.add(key);
    return value == null ? tag : tag.replace(/aria-label="[^"]*"/, `aria-label="${value}"`);
  });
  if (missing.size) throw new Error(`src/i18n/pl.ts is missing: ${[...missing].join(', ')}`);
  return out;
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

/** schema.org JSON-LD: the publisher (Organization), the site and the app (SoftwareApplication). */
function structuredData(lang: Lang): string {
  const org = `${ORIGIN}/#organization`;
  return json({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': org,
        name: 'Hive5',
        url: `${ORIGIN}/`,
        logo: `${ORIGIN}/icon-512.png`,
        sameAs: ['https://github.com/mateuszpalak/hive5'],
      },
      { '@type': 'WebSite', '@id': `${ORIGIN}/#website`, name: 'Hive5', url: `${ORIGIN}/`, inLanguage: ['en', 'pl'], publisher: { '@id': org } },
      {
        '@type': 'SoftwareApplication',
        '@id': `${ORIGIN}/#software`,
        name: 'Hive5',
        url: `${ORIGIN}${HOME[lang]}`,
        inLanguage: lang,
        description: SEO[lang].description,
        applicationCategory: 'BusinessApplication',
        operatingSystem: 'Linux',
        image: `${ORIGIN}/icon-512.png`,
        downloadUrl: `${ORIGIN}/install.sh`,
        license: 'https://www.apache.org/licenses/LICENSE-2.0',
        isAccessibleForFree: true,
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        publisher: { '@id': org },
      },
    ],
  });
}

/**
 * Link previews (X, Slack, LinkedIn, iMessage; PLQ-508), one card per language (PLQ-509, D49): the
 * description and og:url follow the page (the same text and URL as its meta description and canonical),
 * og:locale names the page's language and the other one as the alternate. One image for both.
 * Crawlers need absolute URLs. The image is rendered by og/render.mjs (1200x630 JPEG, public/img/og.jpg).
 */
const SITE = `${ORIGIN}/`;
const OG_IMAGE_ALT = 'The Hive5 logo and the line People and AI agents in one hive, over a felt beehive and bees on a night meadow.';
const OG_LOCALE: Record<Lang, string> = { en: 'en_US', pl: 'pl_PL' };
const openGraph = (lang: Lang) => [
  '<meta property="og:type" content="website">',
  '<meta property="og:site_name" content="Hive5">',
  '<meta property="og:title" content="Hive5">',
  `<meta property="og:description" content="${SEO[lang].description}">`,
  `<meta property="og:url" content="${ORIGIN}${HOME[lang]}">`,
  `<meta property="og:locale" content="${OG_LOCALE[lang]}">`,
  `<meta property="og:locale:alternate" content="${OG_LOCALE[lang === 'en' ? 'pl' : 'en']}">`,
  `<meta property="og:image" content="${SITE}img/og.jpg">`,
  `<meta property="og:image:secure_url" content="${SITE}img/og.jpg">`,
  '<meta property="og:image:type" content="image/jpeg">',
  '<meta property="og:image:width" content="1200">',
  '<meta property="og:image:height" content="630">',
  `<meta property="og:image:alt" content="${OG_IMAGE_ALT}">`,
  '<meta name="twitter:card" content="summary_large_image">',
  '<meta name="twitter:title" content="Hive5">',
  `<meta name="twitter:description" content="${SEO[lang].description}">`,
  `<meta name="twitter:image" content="${SITE}img/og.jpg">`,
  `<meta name="twitter:image:alt" content="${OG_IMAGE_ALT}">`,
];

function page(body: string, lang: Lang): string {
  return [
    '<!doctype html>',
    `<html lang="${lang}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    `<title>${SEO[lang].title}</title>`,
    `<meta name="description" content="${SEO[lang].description}">`,
    `<link rel="canonical" href="${ORIGIN}${HOME[lang]}">`,
    `<link rel="alternate" hreflang="en" href="${ORIGIN}/">`,
    `<link rel="alternate" hreflang="pl" href="${ORIGIN}/pl/">`,
    `<link rel="alternate" hreflang="x-default" href="${ORIGIN}/">`,
    ...openGraph(lang),
    '<meta name="theme-color" content="#0c0e13">',
    '<link rel="icon" type="image/svg+xml" href="/favicon.svg">',
    '<link rel="icon" href="/favicon.ico" sizes="32x32">',
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
    '<link rel="manifest" href="/site.webmanifest">',
    `<script type="application/ld+json">${structuredData(lang)}</script>`,
    '<style>:root{padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0}img{max-width:100%}[hidden]{display:none!important}</style>',
    body.slice(0, body.indexOf('<header')).trim(), // language redirect, font preload, @font-face and <style> from src/page.html
    '</head>',
    '<body>',
    body.slice(body.indexOf('<header')).trim(),
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

/** Icons from the desktop app (same brand mark): favicon.ico, the iOS home screen icon and the manifest icons. */
const ICONS: Record<string, string> = {
  'favicon.ico': 'icon.ico',
  'apple-touch-icon.png': 'ios/AppIcon-60x60@3x.png',
  'icon-192.png': 'android/mipmap-xxxhdpi/ic_launcher.png',
  'icon-512.png': 'icon.png',
};

const args = process.argv.slice(2);
if (args[0] === '--preview') {
  writeFileSync(args[1]!, inlineImages(render()));
  console.log(`preview -> ${args[1]}`);
} else {
  const dist = join(root, 'dist');
  mkdirSync(join(dist, 'pl'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), page(render('en'), 'en'));
  writeFileSync(join(dist, 'pl/index.html'), page(translate(render('pl'), PL), 'pl'));
  for (const f of ['favicon.svg', '_headers', 'install.sh', 'runner.sh', 'server.sh', 'compose.yml', 'robots.txt', 'sitemap.xml', 'site.webmanifest'])
    copyFileSync(join(root, 'public', f), join(dist, f));
  for (const [to, from] of Object.entries(ICONS)) copyFileSync(join(root, '../desktop/src-tauri/icons', from), join(dist, to));
  cpSync(join(root, 'public/img'), join(dist, 'img'), { recursive: true });
  cpSync(join(root, 'public/video'), join(dist, 'video'), { recursive: true }); // hero loop, rendered by video/render.mjs
  cpSync(join(root, 'public/fonts'), join(dist, 'fonts'), { recursive: true }); // self-hosted woff2 + OFL licences (PLQ-518)
  console.log(`built -> ${join(dist, 'index.html')}, ${join(dist, 'pl/index.html')}`);
}
