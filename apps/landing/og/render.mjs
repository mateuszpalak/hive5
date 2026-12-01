/* global document -- page.evaluate callbacks run in the browser */
// Renders the link-sharing card (og:image, PLQ-508) from card.html with Playwright.
//   node apps/landing/og/render.mjs   -> apps/landing/public/img/og.jpg (1200x630 JPEG)
// Uses the landing page's self-hosted fonts (public/fonts), so it needs no network.
// Uses Playwright's Chromium, or the installed Google Chrome when Playwright's browser is missing.
import { chromium } from 'playwright';
import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '../public/img/og.jpg');
const W = 1200;
const H = 630;
const QUALITY = 82;
const LIMIT = 300 * 1024; // link previews fetch the image on demand; keep it small

const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
try {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(join(here, 'card.html')).href, { waitUntil: 'networkidle' });
  await page.evaluate(async () => {
    await document.fonts.ready;
    const img = document.querySelector('img.bg');
    if (img && !img.complete) await new Promise((r) => img.addEventListener('load', r, { once: true }));
  });
  const fonts = await page.evaluate(() => [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family));
  for (const family of ['Bricolage Grotesque', 'Instrument Sans']) {
    if (!fonts.some((f) => f.includes(family))) throw new Error(`${family} did not load (see public/fonts)`);
  }
  await page.screenshot({ path: out, type: 'jpeg', quality: QUALITY, clip: { x: 0, y: 0, width: W, height: H } });
} finally {
  await browser.close();
}
const size = statSync(out).size;
console.log(`og.jpg  ${W}x${H}  ${(size / 1024).toFixed(0)} KiB`);
if (size > LIMIT) throw new Error(`og.jpg is over ${LIMIT / 1024} KiB, lower QUALITY`);
