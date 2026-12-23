# Contributing to Hive5

Thank you for helping. Hive5 is a team workspace for people and AI agents: a central server, a web
UI that also runs inside a Tauri desktop app, and a Rust agent runtime (Hive5 Core). This guide
covers the development setup, the checks to run and the conventions for commits and pull requests.

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md). Security issues go
through [private vulnerability reporting](SECURITY.md), never through a public issue.

## Before you start

- **Read [`AGENTS.md`](AGENTS.md).** It is the short, normative rule book for everyone who changes
  this repository, people and AI agents alike. Owner decisions are recorded in
  [`docs/decisions.md`](docs/decisions.md); the engineering contract is
  [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
- **Open or pick an issue first** for anything bigger than a typo. Product decisions belong to the
  maintainers; a pull request that contradicts a recorded decision will be asked to change.
- **One issue, one branch, one pull request.** Keep unrelated fixes out and list them as follow-ups.

## Development setup

Requirements:

- **Node 26** (exact version in `.node-version`, npm from the `packageManager` field; `mise` or
  `nvm` work). The server runs `.ts` files directly, there is no build step for it.
- **Docker** with `docker compose` (PostgreSQL 17 with pgvector).
- **Rust stable** (via `rustup`) for `crates/hive5-core` and the desktop app, plus the
  [Tauri system dependencies](https://v2.tauri.app/start/prerequisites/) if you work on the desktop
  shell.

First run:

```bash
npm ci                        # always npm ci: dependencies are pinned in package-lock.json
cp .env.example .env          # set SESSION_SECRET and POSTGRES_PASSWORD; set ALLOW_DEV_LOGIN=1 for local work
npm run db:up                 # Postgres on 127.0.0.1:5442
npm run core:build            # optional: Hive5 Core; `npm run dev` starts it when it is built
npm run dev                   # API :3560 + web UI (Vite) :5173 → http://127.0.0.1:5173
```

With `ALLOW_DEV_LOGIN=1` the sign-in screen has a test login (any e-mail, no password). The first
person to sign in becomes the organization owner. The server refuses to start with it in production
or when `HOST` or `HIVE_BASE_URL` is not a loopback address.

The [README](README.md) and [`docs/GUIDE.md`](docs/GUIDE.md) have the details for the desktop app,
Hive5 Core, devices and integrations.

## Checks

Run what your change can break, and paste the real results into the pull request.

| change | commands |
|---|---|
| any TypeScript | `npm run check` (typecheck, lint, format check and the DB-free tests) |
| web, packages, plugins | `npx vitest run apps/web packages` |
| server | `TEST_DATABASE_URL=postgres://hive:<password>@127.0.0.1:5442/hive_test npx vitest run --project server` (Postgres from `npm run db:up`) |
| web build | `npm run build` |
| Rust daemon | `npm run core:test`, `cargo fmt --check` and `cargo clippy --all-targets -- -D warnings` in `crates/hive5-core` |
| desktop shell | `cargo fmt --check` and `cargo clippy --all-targets -- -D warnings` in `apps/desktop/src-tauri` (needs `apps/web/dist`) |
| Rust dependencies | `cargo deny --manifest-path <crate>/Cargo.toml --config deny.toml --locked check` |

`npm run format` and `npm run lint:fix` fix most style issues. The full table, the known
environment-specific failures and the end-to-end smoke test are in `AGENTS.md` section 10.

Tests never use the network: inject fakes (a provider plugin, `FakeCore`, a fake `fetch`).

## Code conventions

- TypeScript is strict (`noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `erasableSyntaxOnly`:
  no enums, namespaces or constructor parameter properties).
- Module boundaries are enforced by lint: a server module talks to other modules only through
  `ctx.services` and bus events; a web module imports only `@/shell`, `@/ui`, `@hive/contracts` and
  its own files. Shared wire types live in `packages/contracts`.
- Database migrations are new files with a globally unique number inside the module's range; an
  applied migration is never edited (`AGENTS.md` section 4).
- The repository is **English**: code, comments, UI copy, log and error messages, docs, commit
  messages, pull requests and issues. Polish exists only as a UI translation (`AGENTS.md`
  section 2).
- UI follows [`docs/DESIGN.md`](docs/DESIGN.md): `@/ui` components, theme tokens, light and dark
  themes, phone width.
- Add a dependency only when the change needs it, and name it with its licence in the pull request.

## Commits

- Branch from a fresh `main`: `<type>/<issue>-<slug>`, for example `fix/plq-123-thread-unread`.
- [Conventional Commits](https://www.conventionalcommits.org/) subjects:
  `feat(chat): …`, `fix(herdr): …`, `docs: …`, `chore(deps): …`.
- Small commits at coherent boundaries. Do not commit `.env`, tokens, `data/`, screenshots with
  personal data or local editor and agent configuration; check `git diff --staged`.
- Commits by AI agents end with a `Co-Authored-By:` trailer naming the model.

## Pull requests

The [pull request template](.github/pull_request_template.md) lists what a description needs:
what and why, before and after for behaviour changes, migrations, changes to shared files,
decisions taken, a test plan with the commands you actually ran and their results, and what was
not verified. A green build is not proof that a UI works: check it in a browser, in both themes and
at phone width, and say so.

Maintainers review and merge. Contributors, people and agents, never merge their own pull request.

## Borrowed code and licences

Hive5 is licensed under the [Apache License 2.0](LICENSE). By contributing you agree that your
contribution is licensed under the same terms (section 5 of the licence).

Code from outside the project is accepted only under a permissive licence: the copied file keeps
its original header and says where it came from, and the source is listed in [`NOTICE`](NOTICE).
From copyleft or noncommercial sources take ideas only, and don't name the projects you took ideas
from (`AGENTS.md` section 8).
