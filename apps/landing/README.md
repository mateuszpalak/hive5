# Hive5: landing page

A static product page (PL/EN) with download buttons ("coming soon" for now) and a link to the repository, hosted as a Cloudflare Worker with static files (https://hive5.run, www.hive5.run).

- `src/page.html`: content and styles (Polish in the HTML, English in the `EN` dictionary in the script at the bottom).
- `build.ts`: assembles `dist/index.html` (integration logos from apps/web/src/modules/marketplace/logos, icons, the bee).
- Language: automatically from the browser, a PL/EN switch, or `?lang=en`.
- `src/worker.ts` + `src/range.ts` — a tiny Worker that runs only for `/video/*` (`run_worker_first`) and answers `Range` with `206` (Workers Static Assets ignore `Range`, and Safari plays mp4 only with byte ranges; PLQ-482). Tests: `npx vitest run --project packages apps/landing`.
- `src/hero-video.{html,css,js}` — the hero backdrop: a 10 s seamless loop (`public/video/`), poster `<picture>` (AVIF/WebP; a 720x1280 cut for portrait screens), playback only on screen, in a visible tab and without `prefers-reduced-motion`.

## Hero loop (`video/`)

The loop is composed, not filmed: `video/scene.html` draws the generated plush layers in `video/layers/`
(night meadow plate, felt hive with a pentagon door, foreground grass, bee poses without wings; the
wings, fireflies, pollen, glow and parallax are drawn in canvas) as a pure function of time, with
whole cycles per loop so the first and last frames match. Bees never squash to turn around: the
carrier bee swaps through 3/4, front and back poses (`bee-carry-{3q,front,back-3q,back}`) while it
banks, dissolving between opaque per-pose buffers over about two frames; the other bees keep their
facing. To change it, open
`video/scene.html?w=1920&h=1080&t=5` in a browser, edit, then re-render:

```bash
node apps/landing/video/render.mjs        # 1920x1080 + 720x1280 at 30 fps -> public/video/*.{webm,mp4} + posters
node apps/landing/video/render.mjs --frames 6   # stills only, into video/frames/
```

It needs `ffmpeg` (libvpx-vp9, libx264) and ImageMagick with AVIF. The layer art was generated with
Codex `gpt-image` for Hive5 (our own art, no third-party assets).

## Deployment

The domains are pinned in `wrangler.toml` (`routes`, `custom_domain = true`); the hive5.run zone is in Cloudflare.

## Every deployment

```bash
npm run landing:deploy      # build + wrangler deploy
```

Needs a logged-in Wrangler (`npx wrangler login`) or `CLOUDFLARE_API_TOKEN`.
