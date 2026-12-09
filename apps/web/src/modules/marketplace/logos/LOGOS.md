# Brand logos

`data.ts` holds SVG path data for the tools and vendors marketplace items stand for. It is vendored, so
there is no icon-package dependency at runtime or build time. `../brands.tsx` maps catalog items to these
marks by `kind/slug` and renders them; Settings and the landing page reuse the same data.

The trademarks belong to their owners. We show them only to identify the tool an item integrates with or
describes (nominative use). They are not Hive5 branding and must not be altered beyond recolouring and
cropping, as each vendor's guidelines allow.

| Key | Mark | Source | Licence / terms |
|---|---|---|---|
| `claude` | Claude spark | simple-icons 16.38.1 (`claude`) | Path data CC0 1.0. Trademark Anthropic. |
| `anthropic` | Anthropic "A" | simple-icons 16.38.1 (`anthropic`) | Path data CC0 1.0. Trademark Anthropic. |
| `openai` | OpenAI Blossom (used for Codex) | OpenAI brand kit, `cdn.openai.com/brand/openai-logos.zip` → `OAI_OpenAI-Blossom_Black.svg` (linked from openai.com/brand). viewBox cropped to the mark, path unchanged. | Trademark OpenAI. Use as per openai.com/brand: shown unmodified, black on light, flipped to the foreground on dark. |
| `github` | Invertocat | simple-icons 16.38.1 (`github`), from github.com/logos | Path data CC0 1.0. Trademark GitHub. |
| `gitlab` | Tanuki | simple-icons 16.38.1 (`gitlab`) | Path data CC0 1.0. Trademark GitLab, about.gitlab.com trademark guidelines. |
| `linear` | Linear | simple-icons 16.38.1 (`linear`) | Path data CC0 1.0. Trademark Linear. |
| `sentry` | Sentry | simple-icons 16.38.1 (`sentry`), from sentry.io/branding | Path data CC0 1.0. Trademark Functional Software (Sentry). |
| `jira` | Jira | simple-icons 16.38.1 (`jira`) | Path data CC0 1.0. Trademark Atlassian. |
| `notion` | Notion | simple-icons 16.38.1 (`notion`) | Path data CC0 1.0. Trademark Notion Labs. |
| `vercel` | Vercel triangle | simple-icons 16.38.1 (`vercel`) | Path data CC0 1.0. Trademark Vercel. |
| `google` | Google "G" | simple-icons 16.38.1 (`google`) | Path data CC0 1.0. Trademark Google. |
| `git` | Git logo | simple-icons 16.38.1 (`git`), from git-scm.com/community/logos | Logo by Jason Long, CC BY 3.0. |
| `go` | Go logo (the official wordmark, not the gopher) | simple-icons 16.38.1 (`go`), from go.dev/blog/go-brand | Path data CC0 1.0. Trademark Google, Go brand guidelines. |
| `python` | Python two-snake logo, in the official blue `#3776AB` and yellow `#FFD43B` | simple-icons 16.38.1 (`python`) path, split into its two snakes and coloured as the python.org/community/logos mark | Path data CC0 1.0. Trademark Python Software Foundation, PSF Trademark Usage Policy. |
| `ruby` | Ruby gem | simple-icons 16.38.1 (`ruby`), from ruby-lang.org/en/about/logo | Ruby logo © Yukihiro Matsumoto, CC BY-SA 2.5. |
| `rust` | Rust gear | simple-icons 16.38.1 (`rust`), from rust-lang.org/policies/media-guide | CC BY-SA 4.0 per simple-icons metadata; Rust Foundation media guide. |
| `tailscale` | Tailscale nine dots | simple-icons 16.38.1 (`tailscale`), from tailscale.com/press | Path data CC0 1.0. Trademark Tailscale Inc. |
| `typescript` | TypeScript "TS" square | simple-icons 16.38.1 (`typescript`), from typescriptlang.org/branding | Path data CC0 1.0. Trademark Microsoft. |

## Adding a logo

1. Take the path from simple-icons (`npm view simple-icons`, `icons/<slug>.svg`) when the brand is there
   and its official mark is single-colour. Otherwise use the vendor's own SVG from their brand or press
   page, with only its path data kept.
2. Add an entry to `LOGOS` in `data.ts`. Black or very dark marks get `dark: 'fg'` so they stay visible in
   dark mode.
3. Map the catalog item in `CATALOG_BRANDS` (`../brands.tsx`) by `kind/slug`, and add a row here.
