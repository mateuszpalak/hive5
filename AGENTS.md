# Hive5 engineering rules for agents

This file is the normative entry point for every AI agent (and person) changing this repository.
It is short on purpose: when a rule here and a longer document disagree, this file and
[`docs/decisions.md`](docs/decisions.md) win, and the longer document gets fixed.

Where the details live:

| document | what it is |
|---|---|
| [`docs/decisions.md`](docs/decisions.md) | numbered owner decisions `D1…Dn` (date, context, decision, consequences, PRs) |
| [`docs/decision-map.md`](docs/decision-map.md) | which files implement which decision (D91: code carries no comments) |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | engineering contract: modules, services, events, DB, migrations, tests |
| [`docs/PLAN.md`](docs/PLAN.md) | product spec, §1–§15 |
| [`docs/DESIGN.md`](docs/DESIGN.md) | design rules for `apps/web/src/styles.css` and `apps/web/src/ui/*` |
| [`docs/HIVE5-CORE.md`](docs/HIVE5-CORE.md) | normative design of the Rust daemon `hive5-core` and the runner protocol |
| `apps/server/src/modules/<m>/README.md` | module-local contracts and known gaps |

## 1. Scope and owner gates

- Work starts from a **Linear issue** (`PLQ-xxx`). One issue = one branch = one pull request.
  Don't bundle unrelated fixes; note them in the PR as follow-ups instead.
- The owner reviews and merges. **An agent never merges its own PR** and never pushes to `main`.
- An agent never replaces a required human decision: not on a workflow gate, not on a tool
  approval, not on a handoff, not in review. Agent opinion is input, never an approval (D5).
- Product decisions the owner made are recorded in `docs/decisions.md`. If your change contradicts
  one, stop and ask; if the owner decides differently, add a new decision that says
  "supersedes Dn" instead of editing the old one.

## 2. Repository layout and stack

- Node 26 (runs `.ts` directly via type stripping), TypeScript strict, **npm workspaces**:
  `packages/contracts`, `packages/plugin-sdk`, `packages/hive5-core-client`, `apps/server`,
  `apps/web`, `apps/desktop`. Not workspaces: `plugins/<slug>/<semver>/` (code plugins, own
  `tsconfig.plugins.json`), `catalog/<kind>/` (marketplace content), `crates/hive5-core` (Rust,
  Cargo), `apps/landing` (static site).
- Server: Fastify 5 + `@fastify/websocket`, zod, PostgreSQL 17 (pgvector) via porsager `postgres`.
- Web: React 19 + Vite + Tailwind 4 + TanStack Router/Query. Runs in the browser and inside Tauri.
- Desktop: Tauri 2 (Rust) shell around the web build, with `hive5-core` as a sidecar (D2, D3).
- TS rules from `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`
  (`import type`), `erasableSyntaxOnly` (no enums, namespaces or constructor parameter
  properties). Server relative imports carry the `.ts` extension; web imports use `@/` without one.
- Language: the repository is **English**: code, comments, log and error messages, docs, catalog
  and plugin content, commits, pull requests and GitHub issues. English is the default UI language;
  Polish exists only as a translation (the `pl` translation files). Applied migrations and published
  plugin / catalog versions stay as they are (immutable; for plugin / catalog versions from the
  first release on, after the one-time pre-release reset to 0.1.0, D90). Discuss with the owner in the language
  they use.
- No em dash (U+2014) anywhere: code, comments, docs, UI strings, catalog and plugin content,
  commits and PR text. Use a colon, comma, period and a new sentence, parentheses, or a plain
  hyphen in ranges. `npm run check:em-dash` (part of `npm run check` and CI) fails on one outside
  applied migrations and published (non-latest) plugin / catalog versions; a new plugin or catalog
  version must be clean.
- No comments in code (D91): TS/JS, Rust (doc comments too), CSS, shell, YAML and TOML describe
  themselves. Put what a comment would say into a name, a type, a named constant or a test; a
  security or decision reason goes into one line of the module README or the docs, citing `Dn`
  (which files implement which decision: `docs/decision-map.md`). Allowed: licence / attribution
  notices (§8), tool directives (`eslint-disable…` with a reason, `@ts-expect-error`, triple-slash
  references, shebangs, `prettier-ignore`, `# shellcheck disable=…`, Rust `// SAFETY:`), and Rust
  doc comments that generate the published JSON Schema / OpenRPC (`JsonSchema`) or the
  `hive5-core --help` text (clap). `npm run check:comments` (part of `npm run check`) fails on
  anything else; `node scripts/check-comments.ts --fix` removes it.
- UI language (D42): every UI string goes through an i18n catalog (`defineMessages` from `@/shell`
  / `@/lib/i18n`) with both `en` and `pl` entries, no em dash; dates and numbers through the locale
  helpers in `@/lib/i18n`, never a hard-coded `'pl-PL'`. Polish wording follows the glossary in
  `apps/web/src/lib/i18n/README.md` (e.g. the plural of agent is "agenty", D45).

## 3. Module boundaries

- **Server modules** live in `apps/server/src/modules/<name>/` and export `register(ctx)`; they are
  auto-discovered. They import only from `apps/server/src/sdk.ts` and their own directory.
  Other modules are reached **only** through the typed service registry (`ctx.services.<name>`,
  interfaces in `packages/contracts/src/services/<module>.ts`) and bus events (`HiveEventMap` in
  `packages/contracts/src/events.ts`). Never import another module's files, never duck-type a
  service (`typeof svc.x === 'function'`), never call another service inside `register()` (use
  `ctx.onReady`). Service interfaces have no optional methods and no setters that wire a dependency
  later. Layers `apps` < `chat` < `agents` < `tasks` < `workflows` < `automations` < integrations: a lower
  module reaches a higher one only through a port in `packages/contracts/src/services/ports.ts`
  (lint `hive/service-layers`, D95, D100).
- **Web modules** live in `apps/web/src/modules/<name>/module.tsx` (`defineWebModule`) and import
  only `@/shell`, `@/ui`, `@hive/contracts` and their own files. Cross-module UI goes through slots
  (`<ModuleSlot>`, `slotEntries(...)`, e.g. `chat.message.after`, `dashboard.decision`,
  `catalog.icon`), never through `../<other-module>/…`. Never import `@tauri-apps/*` in a module:
  native features go through `platform` (`apps/web/src/platform`).
- Shared wire types, events and service methods go into `packages/contracts` (never a private
  copy). Contracts must not depend on `@hive/plugin-sdk`; server-only extensions use declaration
  merging in the module's `types.ts`.
- Shared code (`apps/server/src/core`, `apps/server/src/app.ts`, `packages/*`,
  `apps/web/src/{app,ui,lib,platform}`, root configs) changes only together with every caller,
  and the PR says so ("Changes to shared files").
- The `hive5-core` protocol changes in three places at once: `docs/HIVE5-CORE.md`,
  `packages/hive5-core-client/src/protocol.ts` and `crates/hive5-core/schema/hive5-core.openrpc.json`.
- Code plugins pin `manifest.sha256`; changing a released plugin version's files fails the test;
  bump the version instead. Every version started again at 0.1.0 before the first release (D90);
  released versions are immutable from the first release on.
- Module boundaries hold in tests too and are lint errors (§10): a server test may use `app.ts` and
  the core, never another module.

## 4. Database and migrations

- File: `apps/server/src/modules/<m>/migrations/NNN_<m>_<description>.sql` (core:
  `apps/server/src/core/migrations/`). `NNN` must be inside the module's range: core 000–099,
  chat 100–199, agents 200–299, marketplace 300–399, tasks 400–499, workflows 500–599,
  automations 600–699, knowledge 700–799, other modules 800–999 (runners 800–849, a2a 850–869,
  team 870–879, dashboard 880–889, canvas 890–899, readiness 900–909). Ranges and the name pattern are enforced at
  startup (`apps/server/src/core/migrate.ts`).
- Numbers are **globally unique**; a duplicate aborts startup. Parallel branches pick a free
  number with a gap (e.g. 117, 209, 215) and say in the PR which number they took. Before opening
  a PR, check `origin/main` for a collision.
- Applied migrations are **immutable** (checksum). Add a new file; never edit an applied one.
- All pending migrations run in one transaction: no `CREATE INDEX CONCURRENTLY`.
- Cross-module foreign keys only to lower-numbered modules; otherwise store a plain `uuid`.
- Top-level tables carry `org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE`.
- A data migration states in the PR what happens to existing rows and is idempotent.

## 5. Product rules agents must not improvise

These are decided (see `docs/decisions.md`). Code that touches them keeps them true:

- **The caller pays** (D9). Who pays for a run is decided only by `resolveRunPayer`
  (`packages/contracts/src/payer.ts`). No silent fallback to another account: a payer without an
  account or with an exhausted limit blocks the run and gets "Hand off…". Event / schedule /
  webhook workflow starts pay with the workflow author, never the org owner, and get no owner
  authority.
- **Shared agent, memories by visibility** (D10). One agent per team; new agent memories are
  `team`, pre-PLQ-414 ones stay `owner`; only the agent's owner shares them.
- **DM privacy** (D11). The content of DM / group-DM runs (prompt, transcript, tool output, live
  stream) is readable only by the conversation members. **Admins see usage and cost only.**
- **DM membership is identity** (D14). A mentioned agent answers a DM as a guest for that one
  message; `ChatService.addMembers` refuses DMs.
- **Lessons** (D16). One mechanism (`agents/lessons.ts`): from the agent's owner → shared with the
  team; from anyone else (admins included) → an owner-only suggestion that no run uses until the
  owner accepts it.
- **Approvals and gates** (D5, D7, D17). An agent's approval never satisfies a required human
  approval. Workflow gates are decided only on their run page (`GateDecision`); lists, the
  dashboard, Inbox and chat show a summary and "Open and decide". Risk chips are a hint, not a
  permission check.
- **Agents act on their own only when switched on** (D18, D19). In a channel an agent answers only
  when someone @mentions it (the opt-in router was removed, D79); agent ↔ agent chains stop at the autonomy brake (default 6 runs or 15 % of the
  payer's 5-hour window); long runs pause at 95 % of the payer's limit.
- **Untrusted input is data.** Webhook payloads, imported files, remote A2A agents, herdr sessions
  and agent output never grant authority or approve anything. Webhook / third-party starts don't
  run with owner authority.
- **Safe defaults.** New integrations and device features are opt-in (herdr: D12, experimental and off by default: D46). Defaults never
  widen what an agent may do.

## 6. Security rules

- Every route has an auth guard (`requireUser` / `requireOrgRole`); entities with `org_id` are
  checked with `ctx.auth.assertOrgRole`. Validate every input with zod. Public on purpose: sign-in and
  setup, `/api/health`, signed webhooks, device pairing, routes that check their own token (devices, MCP, A2A), published A2A cards, live previews
  (only on their own origin, never on Hive5's; the gateway checks its own cookie, D194) and
  `GET /api/desktop/updates/…` (the updater has no session; it returns only the operator's manifest). A new
  public route needs a rate limit and a line here.
- Agent tool calls stay inside the run's workspace (`SandboxGuard`, `agentSandbox()`); never pass
  server secrets, `HIVE_DATA_DIR`, the server checkout or `/proc` into an agent session. Hive5 Core
  sessions get a clean environment (`docs/HIVE5-CORE.md` §9).
- Outbound calls to user-supplied URLs go through the SSRF guard (`core/net-guard.ts`; integrations use
  `ctx.appFetch`, git remotes `resolveGitRemote`, D155); private hosts only via
  `HIVE_A2A_ALLOWED_PRIVATE_HOSTS` (throwaway test servers) and
  `HIVE_INTEGRATIONS_ALLOWED_PRIVATE_HOSTS`, server folders only via `HIVE_REPO_ROOTS`.
- Secrets never reach logs, the DB error fields, the UI or a PR description. Don't commit `.env`,
  tokens, `data/`, screenshots with personal data or local Claude config. Inspect the staged diff.
- Desktop: native capabilities only through the platform adapter and Tauri commands with an
  allowlist (`apps/desktop/src-tauri`); never expose a generic shell / fs channel to the webview.
- CORS for the desktop origin allows `GET, HEAD, POST, PUT, PATCH, DELETE` (D8); keep the list
  explicit when touching `app.ts`.
- On a shared production host never touch containers, volumes or ports that are not Hive5's
  (the host-specific list is kept outside the repository). Docker there may need
  `sg docker -c '…'`.

## 7. Design rules (from `docs/DESIGN.md`, D15, D113)

- The look is the Hive5 v2 design system (D113): the system font on Apple devices and Inter elsewhere (D236), JetBrains Mono (bundled, no font CDN),
  cool neutrals, honey as the only brand colour. New code uses the v2 tokens (`bg`, `panel`,
  `raised`, `ink`, `muted`, `subtle`, `line`, `line-strong`, `selected`, `honey`, `waiting`, the
  status colours); the older names (`surface`, `fg`, `border`, `accent`…) are aliases.
- Cards, rows, tiles and panels are **neutral surfaces** (`bg` / `panel`, `line` / `line-strong`).
  No state-tinted backgrounds or state-coloured borders on a card.
- A state is a **chip with a dot or an icon and a word**: `<Badge tone="…">` from `ui/Badge.tsx`.
- **Amber means only "waiting for a person"**: `tone="waiting"` and the `waiting` / `on-waiting`
  tokens. Everything else that needs attention is `tone="warning"` (neutral chip, caution icon).
- Honey (`honey`, alias `accent`) is the brand: primary button, selection, unread counters, focus
  rings; never a state.
- Agents are the plush felt bee at every size (`<Avatar kind="agent">`, D122), people round
  initials. No emoji in the UI (D113).
- **Three control heights** (D68, D113, D224): with a mouse `h-control-sm` 28 px, `h-control-md` 32 px
  (default), `h-control-lg` 36 px; on touch screens 44 px, so nothing tappable is under 44 px.
  Brand forms (sign-in, first run) alone use `xl` 40 px. Use the `Button` / `Input` / `Select` /
  `Tabs` sizes; no `h-7/h-8/h-9`.
- Use `@/ui` components and Tailwind tokens from `styles.css`; no hard-coded hex colours. Light and
  dark themes both work; every page works at phone width; respect `prefers-reduced-motion`.
- Things that need me while I'm elsewhere go to the Notice Island, not to a toast.

## 8. Licensing and provenance (D39, D93)

- Hive5 itself is **Apache-2.0** (`LICENSE`, `NOTICE`; D39). New `package.json` / `Cargo.toml`
  files say `"license": "Apache-2.0"`.
- The repository does not name the projects or products Hive5 takes ideas from (D93). It names
  only real integrations and the attributions a licence requires. `npm run check:names` (part of
  `npm run check`) fails on a known source name outside the allowlisted attribution files; the
  list of sources is kept outside the repository.
- From a source under a copyleft or noncommercial licence: ideas only. No code, CSS, tokens,
  icons, assets or copy.
- Outside code only under a permissive licence, and only with its licence kept: the copied file
  keeps the original copyright and licence header and says where it came from and what changed,
  and the source is listed in `NOTICE` under "Included code" (or in `THIRD_PARTY_NOTICES.md` when
  its licence asks for the full text).
- A new dependency is named in the PR with its licence. Don't add dependencies the issue doesn't
  need.

## 9. Delivery: branches, commits, pull requests

- Branch from fresh `origin/main`: `<type>/plq-<id>-<slug>` (`feat/…`, `fix/…`, `docs/…`).
  Work in your own worktree; other agents work in parallel on other issues.
- Small commits at coherent boundaries; Conventional-Commit style subjects
  (`feat(chat): …`, `fix(herdr): …`, `docs: …`).
- **Commits are signed** (SSH signing is configured). Never bypass signing: no `--no-gpg-sign`,
  no `-c commit.gpgsign=false`, no unsigned rewrites. If signing fails, stop and report.
- Agent commits end with a `Co-Authored-By:` trailer naming the agent model.
- The commit (or PR body) contains `Fixes PLQ-xxx` so Linear links and closes the issue.
- Before committing: inspect `git diff --staged`, run the applicable checks (§10), verify no
  private or generated files are staged.
- PR description (English): what and why, before/after when behaviour changes, migrations,
  changes to shared files, decisions taken (and whether they need a `docs/decisions.md` entry),
  a test plan with checkboxes that lists **the commands actually run and their results**, and
  what was not verified. Claude Code PRs end with the "Generated with Claude Code" line.
- When several PRs are merged without CI, a separate post-merge verification PR checks `main`
  and fixes cross-PR bugs (D21).

## 10. Testing and evidence of verification

Run what your change can break; don't re-run unchanged broad suites for a docs-only change.

| change | commands |
|---|---|
| any TS | `npm run typecheck`, `npm run lint`, `npm run format:check` (or all of it plus the DB-free tests: `npm run check`) |
| web / packages / plugins | `npx vitest run apps/web packages` (one module: `npx vitest run apps/web/src/modules/<m>`) |
| server | needs Postgres: `npm run db:up` (127.0.0.1:5442), then `TEST_DATABASE_URL=postgres://hive:<pw>@127.0.0.1:5442/hive_test npx vitest run apps/server/src/modules/<m>` (whole server: `npx vitest run --project server`). Without `TEST_DATABASE_URL` the tests use `POSTGRES_PASSWORD` (default `hive`) on the same port |
| web build | `npm run build` |
| Rust daemon | `npm run core:test`; `cargo fmt --manifest-path crates/hive5-core/Cargo.toml --check`; `cargo clippy --locked --manifest-path crates/hive5-core/Cargo.toml --all-targets -- -D warnings` |
| desktop shell | in `apps/desktop/src-tauri`: `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings` (needs `apps/web/dist`, e.g. `npm run build`) |
| Rust dependencies | `cargo deny --manifest-path <crate>/Cargo.toml --config deny.toml --locked check` (policy: `deny.toml`) |
| end to end | `npm run smoke` against a fresh DB with `ALLOW_DEV_LOGIN=1` (see `docs/ARCHITECTURE.md`) |

- `npm run check` = em dash check + comment check + name check (D93) + Rust function size + typecheck + lint + duplication + format check + `npm run test:unit` (the web and packages
  vitest projects, the latter with `scripts/*.test.ts`; server tests need Postgres and are not in it). `npm run format` / `npm run lint:fix`
  fix what they can. Prettier skips Markdown, HTML, Rust and the integrity-hashed `plugins/*/<version>/`
  and `catalog/` (`.prettierignore`).
- Module boundaries are lint errors (`tools/eslint-config`, rule `hive/module-boundaries`): a web
  module imports only `@/shell`, `@/ui`, `@hive/contracts`, packages and its own files; a server
  module never imports another module (use `ctx.services`) and reaches the core only through
  `src/sdk.ts` (tests may use `app.ts`/`core`, never another module; shared fixtures live in
  `apps/server/test/`); `@hive/contracts` imports only `zod`. Need something from the app in a web
  module? Export it from `apps/web/src/shell.ts`.
- **Size and quality ratchet (D92).** Over-limit code that existed when a limit came in is listed in
  a committed baseline; new code must stay under the limit, a baselined entry may only shrink, and
  the baseline is lowered in the same PR that shrinks it. Never raise a baseline entry or add one
  to make a check pass: split the code instead.
  - TS/TSX (ESLint `hive/size-limit`, production code, not tests): a file has at most 600 code
    lines, a function 120 (TSX 200). Baseline: `tools/eslint-config/size-baseline.json`.
  - Counted rules (ESLint bulk suppressions in `eslint-suppressions.json`, per file and rule): no
    `as unknown as` in production code; no `api.get<T>()`, `api.post<T>()` or another `api.*` call
    with a type argument in `apps/web` (pass a response schema instead); type-aware `switch-exhaustiveness-check`, `no-floating-promises` and
    `no-misused-promises` in `apps/server`, `packages` and plugin tests. A file over its count fails;
    a file under it fails until the count is lowered.
  - `npm run lint:baseline` lowers both baselines to the current code and drops fixed or deleted
    entries; it never raises one. `npm run lint` also fails when a baseline names a file that no
    longer exists. `node scripts/lint-baseline.ts --reset` rewrites them and needs an owner decision.
  - Rust (`node scripts/check-rust-fn-size.ts`, clippy `too_many_lines`, threshold 120 in each
    crate's `clippy.toml`): a function over the limit carries `#[allow(clippy::too_many_lines)]` and an
    entry in `scripts/rust-fn-size-baseline.json`; growing fails, and so does shrinking until
    `node scripts/check-rust-fn-size.ts --update` lowers the entry.
  - Duplication (`npm run check:dup`, jscpd, `.jscpd.json`): at most 1 % duplicated lines in
    production TS, TSX, JS and Rust (tests, i18n catalogs, generated files and older plugin versions
    are ignored). List the clones with `npm run check:dup -- --reporters console`.
- CI (`.github/workflows/ci.yml`) runs lint + format check + em dash check + comment check + name check + Rust function size + duplication, typecheck, build, `npm test` in 4 parallel shards on pgvector
  Postgres, the server image build with the check that it has no Claude Code CLI and no Claude Agent SDK (D178), `cargo test`, cargo fmt + clippy for both Rust crates, cargo deny, root run-as tests and
  Windows checks.
- Tests use no network: inject fakes (provider plugin, `FakeCore`, fetch). Server tests clone a
  per-run template DB, so parallel runs don't interfere.

**Known environment-specific failures** (report them as such, don't "fix" them in an unrelated PR):

- `plugins/claude/test/sandbox.test.ts` fails on macOS (`/var` vs `/private/var` temp paths).

**Evidence discipline**

- Name what was proven and how: fixture / fake, real local stack, real external service, packaged
  desktop app, owner acceptance. Never present fixture output, a skipped test or an account-limit
  error as success.
- A green build is not proof of runtime behaviour. UI changes are checked in a browser (light and
  dark, desktop and phone width) and the PR says so; unchecked items stay unchecked
  (e.g. "launch the macOS build").
- A failure that also happens on unmodified `main` is stated with that evidence.

## 11. Recording decisions

- A product or architecture choice the owner makes in an issue, a review or a chat becomes a new
  entry `Dn (YYYY-MM-DD)` in `docs/decisions.md` in the same PR that implements it.
- Entries are append-only. A change of mind is a new entry that says "supersedes Dn"; the old
  entry gets a one-line "Superseded by Dm" note and nothing else.
- Cite decisions (`D9`) in PR descriptions, code review and docs when you rely on them.
