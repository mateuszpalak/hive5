/* global window, document -- page.evaluate callbacks run in the browser */
// Renders the hero loop (scene.html) frame by frame with Playwright and encodes the web videos.
//   node apps/landing/video/render.mjs            -> apps/landing/public/video/hero{,-mobile}.{webm,mp4} + posters
//   node apps/landing/video/render.mjs --frames 4 -> only stills (quick look), into $OUT or ./frames
// Needs ffmpeg with libvpx-vp9 and libx264, and ImageMagick with AVIF for the posters.
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, statSync, existsSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '../public/video');
const FPS = 30;
const TYPES = { '.html': 'text/html', '.webp': 'image/webp' };

const server = createServer((req, res) => {
  const file = join(here, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!file.startsWith(here) || !existsSync(file) || statSync(file).isDirectory()) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/scene.html`;

const args = process.argv.slice(2);
const stills = args[0] === '--frames' ? Number(args[1] ?? 4) : 0;
const only = process.env.ONLY; // 'desktop' | 'mobile'
const variants = [
  { name: 'hero', w: 1920, h: 1080, crf: { vp9: 34, x264: 24 } },
  { name: 'hero-mobile', w: 720, h: 1280, crf: { vp9: 33, x264: 24 } },
].filter((v) => !only || (only === 'mobile') === v.name.endsWith('mobile'));

const browser = await chromium.launch();
try {
  for (const v of variants) {
    const page = await browser.newPage({ viewport: { width: v.w, height: v.h }, deviceScaleFactor: 1 });
    await page.goto(`${base}?w=${v.w}&h=${v.h}`);
    await page.waitForFunction(() => document.title === 'ready');
    const T = await page.evaluate(() => window.hero.T);
    const total = Math.round(T * FPS);
    if (stills) {
      const dir = process.env.OUT ?? join(here, 'frames');
      mkdirSync(dir, { recursive: true });
      for (let i = 0; i < stills; i++) {
        const t = (i / stills) * T;
        await page.evaluate((t) => window.hero.draw(t), t);
        await page.screenshot({ path: join(dir, `${v.name}-${String(i).padStart(2, '0')}.png`) });
      }
      continue;
    }
    const frames = join(tmpdir(), `hive5-${v.name}-frames`);
    rmSync(frames, { recursive: true, force: true });
    mkdirSync(frames, { recursive: true });
    // Frames 0..total-1; frame `total` would equal frame 0, so the loop closes without a duplicate.
    for (let i = 0; i < total; i++) {
      await page.evaluate((t) => window.hero.draw(t), i / FPS);
      await page.screenshot({ path: join(frames, `f${String(i).padStart(4, '0')}.png`) });
    }
    await page.close();
    mkdirSync(outDir, { recursive: true });
    const input = ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(frames, 'f%04d.png')];
    const webm = join(outDir, `${v.name}.webm`);
    const vp9 = ['-c:v', 'libvpx-vp9', '-crf', String(v.crf.vp9), '-b:v', '0', '-row-mt', '1', '-pix_fmt', 'yuv420p', '-an', '-g', String(total)];
    execFileSync('ffmpeg', [...input, ...vp9, '-pass', '1', '-passlogfile', join(frames, 'vp9'), '-f', 'null', '/dev/null']);
    execFileSync('ffmpeg', [...input, ...vp9, '-pass', '2', '-passlogfile', join(frames, 'vp9'), webm]);
    const mp4 = join(outDir, `${v.name}.mp4`);
    execFileSync('ffmpeg', [
      ...input,
      '-c:v',
      'libx264',
      '-preset',
      'veryslow',
      '-tune',
      'film',
      '-crf',
      String(v.crf.x264),
      '-profile:v',
      'high',
      '-pix_fmt',
      'yuv420p',
      '-an',
      '-movflags',
      '+faststart',
      '-g',
      String(total),
      mp4,
    ]);
    // Poster = the first frame, which is also the frame the loop returns to.
    const first = join(frames, 'f0000.png');
    execFileSync('magick', [first, '-quality', '70', join(outDir, `${v.name}-poster.webp`)]);
    execFileSync('magick', [first, '-quality', '50', join(outDir, `${v.name}-poster.avif`)]);
    for (const f of [webm, mp4, `${v.name}-poster.webp`, `${v.name}-poster.avif`]) {
      const p = f.startsWith('/') ? f : join(outDir, f);
      console.log(`${p.slice(outDir.length + 1)}  ${(statSync(p).size / 1024).toFixed(0)} KiB`);
    }
    rmSync(frames, { recursive: true, force: true });
  }
} finally {
  await browser.close();
  server.close();
}
