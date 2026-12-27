# Hive5: landing page

A static product page (PL/EN) with download buttons (the version for the visitor's system first, the others under "Other versions"; Linux: the one-line installer) and a link to the repository, hosted as a Cloudflare Worker with static files (https://hive5.run, www.hive5.run).

- `src/page.html`: content and styles, written in English; elements to translate carry `data-i18n="<key>"` (inner HTML) or `data-i18n-aria="<key>"` (aria-label).
- `src/i18n/pl.ts`: the Polish translation, one entry per key; a missing key fails the build.
- `build.ts`: assembles `dist/index.html` (English) and `dist/pl/index.html` (Polish, prerendered from the same page with `src/i18n/pl.ts`), with integration logos from apps/web/src/modules/marketplace/logos, icons and the bee.
- Language (PLQ-509): one URL per language, `/` (English, also `x-default`) and `/pl/` (Polish), both plain HTML for crawlers. The URL decides the language (D49): no redirect by browser language and no stored choice; the PL/EN switch is a pair of plain links. Only explicit old links forward: `?lang=pl` / `#pl` on `/` go to `/pl/`, `?lang=en` / `#en` on `/pl/` go to `/`.
- SEO (PLQ-509): per language `<title>`, meta description, `canonical` and `hreflang` alternates (the `SEO` table and `page()` in `build.ts`), JSON-LD (`Organization`, `WebSite`, `SoftwareApplication`), `public/robots.txt`, `public/sitemap.xml` (add a new page there with its alternates), `public/site.webmanifest`; `favicon.ico`, `apple-touch-icon.png` and `icon-{192,512}.png` are copied from the desktop app icons (`apps/desktop/src-tauri/icons`) at build time.
- `src/worker.ts` + `src/range.ts`: a tiny Worker that runs only for `/video/*` and `/download/*` (`run_worker_first`). For `/video/*` it answers `Range` with `206` (Workers Static Assets ignore `Range`, and Safari plays mp4 only with byte ranges; PLQ-482). Tests: `npx vitest run --project packages apps/landing`.
- `src/downloads.ts`: `/download/<key>` redirects to a GitHub Releases asset of `mateuszpalak/hive5` (D126) and `/download/version` names the current desktop app version, see "Downloads" below.
- `src/downloads.html`: the download block, used twice in `src/page.html` (`{{downloads}}`). Without JavaScript every version is listed. The script at the end of `page.html` detects the system (`navigator.userAgentData`, else the user agent) and puts its version first as the honey button, the rest under "Other versions"; phones and tablets get the list and a "desktop app" note. A Mac counts as Apple Silicon unless Chromium reports `architecture: x86` (`getHighEntropyValues`): Safari reports "Intel" on every Mac, so the Intel build is one click away under "Other versions". The Windows installer is not code-signed yet, so the Windows note explains the SmartScreen prompt.
- `public/install.sh`: the desktop installer, served at `https://hive5.run/install.sh` as `text/plain` (`public/_headers`).
- `public/runner.sh`: the headless runner installer for Linux servers (PLQ-506, `docs/RUNNER-VPS.md`), served at `https://hive5.run/runner.sh`; it downloads `core/…` from `/download/` (below).
- `public/server.sh`: the server installer for a Linux VPS with Docker (PLQ-525, `docs/SELF-HOSTING.md`), served at `https://hive5.run/server.sh`; it downloads `compose.yml` (below) from the same origin, writes `.env` and starts the stack. `src/installers.test.ts` checks the contract it shares with `compose.yml`.
- `public/compose.yml`: the self-hosted server stack (PLQ-524, `docs/SELF-HOSTING.md`), served at `https://hive5.run/compose.yml`. It is a copy of `deploy/compose.yml`: edit that file and copy it here; `src/compose.test.ts` fails when the two differ.
- Layout (PLQ-802, D141): hero with one honey download and an outlined "Self-host with Docker", the app window with three tabs (chat, tasks, workflow; chat alone without JavaScript), a proof strip of plain facts (never invented numbers or quotes), integrations, the lifecycle as a timeline, features, the swarm in one row, the "high five" handoff (the only place the name pun appears), where agents run with a topology diagram, pricing, FAQ beside a GitHub link, the closing call, a footer with link columns.
- Header (D122, D131): like the app header, the wordmark is the app icon (`public/favicon.svg`, inlined by `build.ts` as `{{asset:appicon}}`) and "Hive" with a honey "5" (`<b>`, as before); the footer and the link preview card use the same lockup.
- Design (D73, D113): the page follows the app's v2 design system (`apps/web/src/styles.css`, `docs/DESIGN.md`), dark only (D47). The `:root` block of `src/page.html` mirrors the app's v2 dark tokens as plain CSS variables (copied values, the app CSS is not imported): the planes `bg` / `panel` / `raised`, the text levels `ink` / `muted` / `subtle`, the white hairlines `line` / `line-strong`, `selected`, honey as the only brand colour, `waiting` / `on-waiting` (amber only for "waiting for a person"), the state colours (chips and meters only), the felt honey primary (D119), the v2 radii, control heights (24 / 28 / 32, 44 on touch), durations and curves; the app's older names (`--fg`, `--surface`, `--border`, `--accent`...) are aliases, like in the app. A change of the app's dark palette is copied here by hand. Buttons (felt honey primary, hairline secondary), chips (a hairline, a dot and a word), neutral cards and grouped lists look like their app counterparts; resting surfaces are flat, only the app window and the hero download panel float. The app window is a hand-built HTML mock of the current shell (rail, section panel with the agents' plush avatars, D122, top bar, the conversation, limit meters with "N% used", D128, the status bar); the gate in chat is a summary with "Open and decide" (D17). It uses the plush mascots from `public/img/mascots` and no screenshot. All text meets WCAG AA on the pixels behind it, including over the hero poster and every frame of the loop (the hero copy has a soft scrim, the downloads sit in a panel, the trust line is pills).
- Fonts (PLQ-518, D73, D113): like the app, text and headlines use **Inter** and commands and numbers **JetBrains Mono**: the app's own files (`@fontsource-variable/inter` 5.3.2 and `@fontsource-variable/jetbrains-mono` 5.3.1, variable weight), self-hosted in `public/fonts` as `inter-v5.3.2-latin{,-ext}.woff2` and `jetbrains-mono-v5.3.1-latin{,-ext}.woff2` (SIL Open Font License 1.1, `public/fonts/OFL-inter.txt` and `OFL-jetbrains-mono.txt`, deployed next to the fonts; `NOTICE`). The `webfonts` script at the top of `src/page.html` adds them with the FontFace API (`font-display: swap`, the fontsource `unicode-range`; latin-ext is fetched up front only on `/pl/`, elsewhere on demand), only after the hero poster, the LCP image, has painted (its `largest-contentful-paint` entry in Chromium, 1 s after `load` as a safety net, the poster's `load` in browsers without that API). Fonts outrank images in the browser's queue, so loading them earlier took bandwidth from the poster and made LCP worse. Until then, and without JavaScript, text uses a metric-matched local fallback ("Inter Fallback": Arial with `size-adjust`, `ascent-override`, `descent-override` measured from the Inter file at weight 400 with fontTools), so the swap barely shifts the layout; mono text falls back to the system mono stack. The poster itself is preloaded (`<link rel="preload" as="image">`, AVIF, portrait or landscape cut); no font is preloaded. `build.ts --preview` swaps the script for inline `@font-face` rules with the latin files as data URIs. `/fonts/*` is cached for a year (`public/_headers`), so a new font file gets a new name. No request goes to Google. Nunito is gone from the landing page and the link preview card (D131).
- `src/hero-video.{html,css,js}`: the hero backdrop: a 10 s seamless loop (`public/video/`), poster `<picture>` (AVIF/WebP; a 720x1280 cut for portrait screens; the poster is the LCP image, so the video sources are attached only after the page `load` event), playback only on screen, in a visible tab and without `prefers-reduced-motion`.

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

## Link preview card (`og/`)

`public/img/og.jpg` (1200x630 JPEG, about 85 KiB) is the `og:image` / `twitter:image` for links to
https://hive5.run (PLQ-508). `og/card.html` lays the Hive5 lockup and the hero line over the first
hero frame (`public/video/hero-poster.webp`); `og/render.mjs` screenshots it with Playwright (its
Chromium, or the installed Google Chrome) and fails if the file grows over 300 KiB. There is one
image (English) for both languages; the tags are `openGraph(lang)` in `build.ts`, with absolute
`https://hive5.run/...` URLs: `/pl/` gets the Polish description, `og:locale` `pl_PL` with
`og:locale:alternate` `en_US` (and the reverse on `/`), and `og:url` equal to the page's canonical
(PLQ-509, D49). After a new hero
poster or a copy change, re-render (offline: the card uses the self-hosted Inter from `public/fonts` and the app icon `public/favicon.svg`, D131; without the Playwright Chromium it tries Google Chrome, then Microsoft Edge):

```bash
node apps/landing/og/render.mjs
```

## Downloads

Desktop app installers, always of the release GitHub marks Latest: the Worker reads its version from
`releases/latest/download/latest.json` (edge-cached 60 s) and answers `302` to the file of the tag
`v<version>`, so the page needs no change for a new release. A missing manifest is `404`, an
unreadable one or a version that is not plain semver `502`.

`/download/version` answers the same version as JSON, `{"version":"0.3.1"}` (`application/json`, cached 60 s, the
same edge-cached `latest.json` read; `404` / `502` as above, never a guessed number). The download block
(`src/downloads.html`) has a hidden "Version" line that the script at the end of `page.html` fills from it and shows;
without JavaScript, on an error or on a value that is not plain semver the line stays hidden.

| key | asset of `v<version>` |
|---|---|
| `app/macos` | `Hive5_<version>_aarch64.dmg` |
| `app/macos-intel` | `Hive5_<version>_x64.dmg` |
| `app/windows` | `Hive5_<version>_x64-setup.exe` |
| `app/linux-deb` | `Hive5_<version>_amd64.deb` |
| `app/linux-rpm` | `Hive5-<version>-1.x86_64.rpm` |
| `app/linux-appimage` | `Hive5_<version>_amd64.AppImage` |

One-command install of the desktop app (PLQ-501; Arch Linux and Omarchy):

```bash
curl -fsSL https://hive5.run/install.sh | sh
```

`install.sh` (POSIX sh, everything inside `main()` on the last line, so a cut-off download runs
nothing) checks `/etc/os-release` (`ID=arch` or `arch` in `ID_LIKE`) and x86_64, reads
`/download/arch/LATEST`, validates the name (`hive5-<ver>-<rel>-x86_64.pkg.tar.zst`), downloads the
package and its `.sha256` into a temporary directory, runs `sha256sum -c`, then `sudo pacman -U
--needed` (plain `pacman` as root; when pacman has no sync databases or cannot get a dependency it
stops with a hint to run `sudo pacman -Syu` first). Any other distribution gets a clear message and exit code 1.
`HIVE5_BASE_URL` points it at another server (tests).

The files live in GitHub Releases of `mateuszpalak/hive5` (D126); `https://hive5.run/download/<key>` (`src/downloads.ts`) maps a key to a release asset. A file answers `302` to `https://github.com/mateuszpalak/hive5/releases/download/<tag>/<name>` (the installers' `curl -L` follows it, https only); `LATEST` is read from a pointer release by the Worker and answered as `200 text/plain` (cached 60 s), so clients need no GitHub API. No release of these is marked Latest: that one is the desktop app's (`latest.json`).

| key | GitHub release (tag) / asset |
|---|---|
| `arch/LATEST` | `arch-latest` / `LATEST` |
| `arch/hive5-<ver>-<rel>-x86_64.pkg.tar.zst` | `arch-hive5-<ver>-<rel>-x86_64` / the same name |
| `arch/hive5-<ver>-<rel>-x86_64.pkg.tar.zst.sha256` | `arch-hive5-<ver>-<rel>-x86_64` / the same name |

Headless runner binaries (PLQ-506, written by `packaging/core/release.sh`, installed by
`public/runner.sh`):

| key | GitHub release (tag) / asset |
|---|---|
| `core/LATEST` | `core-latest` / `LATEST` |
| `core/<release>/hive5-core-x86_64-unknown-linux-musl` | `core-v<release>` / the same name |
| `core/<release>/hive5-core-aarch64-unknown-linux-musl` | `core-v<release>` / the same name |
| `core/<release>/SHA256SUMS` | `core-v<release>` / the same name |

`<release>` is `<crate version>-g<commit>` (e.g. `0.1.0-g1a2b3c4d5e`); the binaries are static (musl)
and run on any Linux distribution. `runner.sh` validates the name, downloads the binary for the
machine's architecture and checks it against `SHA256SUMS` before installing anything.

The Worker answers GET and HEAD; byte ranges and validators come from GitHub after the redirect. It answers 404 for a key that maps to no release asset and for anything that is not `<dir>/<file>` with plain characters (no listing, no `..`, no percent-encoding), and 502 when the pointer release cannot be read or holds no plain name. A released package
is immutable: a new build gets a new `pkgver` or `pkgrel` (`packaging/arch/PKGBUILD`); only `LATEST`
moves.

### Releasing a new Arch package

`packaging/arch/release.sh` builds the .deb with `--remap-path-prefix` for the cargo home, the
rustup home, the repository and `$HOME`, and with `VITE_HIVE_DEFAULT_SERVER_URL` unset (a public
package asks for the server address on first run), runs `packaging/arch/build.sh` + `test.sh`, and
writes the package to `~/plq/hive-dist/` (`HIVE5_DIST`). It then checks that `strings` on both
binaries and the embedded web build (`apps/web/dist`, stored compressed in `hive-desktop`) show no
`/home/`, user name, host name or `ts.net`. With `--upload` (or `--upload-only`, which runs the same
binary check) it uploads the package and its `.sha256` to the GitHub release `arch-<package name>` and moves `arch/LATEST` (the `arch-latest` release) last; a package
name already published with a different checksum is refused (bump `pkgrel`).

Every release needs a logged-in GitHub CLI (`gh auth login`, or `GH_TOKEN` with `contents: write` on the repository) and Docker; on a host where your user is not in the `docker` group wrap the release in `sg docker -c '...'`. Deploying the Worker needs a logged-in Wrangler (the version is pinned in `apps/landing/package.json` and its lockfile; `landing:deploy` installs it there):

```bash
# once, and after a change in apps/landing: the Worker with the /download/* route
npm run landing:deploy

# every release (bump pkgrel in packaging/arch/PKGBUILD or the app version first)
sg docker -c 'packaging/arch/release.sh --upload'
# or publish an already built package from ~/plq/hive-dist:
packaging/arch/release.sh --upload-only

# check
curl -sI https://hive5.run/download/arch/LATEST
curl -fsSL https://hive5.run/download/arch/LATEST
curl -fsSL https://hive5.run/install.sh | head -n 3
```

### Releasing hive5-core for headless runners

```bash
packaging/core/release.sh             # build x86_64 + aarch64 in one docker container (image pinned in packaging/core/Dockerfile, cross-compiled, no emulation), check, into ~/plq/hive-dist/core/<release>/
packaging/core/release.sh --upload    # the same, then the GitHub release core-v<release> and core/LATEST last (needs a clean checkout of a commit on origin/main)
packaging/core/release.sh --upload-only
curl -fsSL https://hive5.run/download/core/LATEST
```

The full release steps (who builds, versions, the desktop sidecar, the checksum) are in
`docs/RUNNER-VPS.md`, "Releasing hive5-core".

End-to-end test of `runner.sh` against a throwaway server (never a real one; ALLOW_DEV_LOGIN=1, fresh
database, a spare port): `HIVE5_TEST_SERVER=http://127.0.0.1:3591 packaging/core/test-runner-sh.sh ~/plq/hive-dist/core`
(systemd in a Debian container, an Ubuntu container without systemd on the other architecture, a
tampered download). On a Linux host whose firewall drops container -> host traffic, run the
throwaway server in a container on a docker network (with `NODE_ENV=test`: test login is refused on a
non-loopback `HOST` otherwise) and pass it with
`HIVE5_TEST_DOCKER_NETWORK=<net> HIVE5_TEST_SERVER_IN_DOCKER=http://<server container>:<port>`.

Manual upload (what `--upload-only` runs, for `F=hive5-<ver>-<rel>-x86_64.pkg.tar.zst`):

```bash
D=~/plq/hive-dist
T=arch-${F%.pkg.tar.zst}
gh release create "$T" --repo mateuszpalak/hive5 --target main --latest=false --title "Hive5 for Arch Linux: $F" --notes "Arch Linux package of the Hive5 desktop app."
gh release upload "$T" --repo mateuszpalak/hive5 --clobber "$D/$F" "$D/$F.sha256"
printf '%s\n' "$F" > "$D/LATEST"
gh release upload arch-latest --repo mateuszpalak/hive5 --clobber "$D/LATEST"
```

Local test of the Worker: `npm run landing:build`, then `npx wrangler dev` in `apps/landing`; it redirects to the real GitHub releases. To install from local files instead, serve a directory with `download/arch/…` over http and point `HIVE5_BASE_URL` at it (as `packaging/core/test-runner-sh.sh` does for `core/`).

## Deployment

The domains are pinned in `wrangler.toml` (`routes`, `custom_domain = true`); the hive5.run zone is in Cloudflare.

## Every deployment

```bash
npm run landing:deploy      # build + wrangler deploy
```

Needs a logged-in Wrangler (`npx wrangler login`) or `CLOUDFLARE_API_TOKEN`.
