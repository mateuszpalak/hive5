<p align="center">
  <img src="docs/assets/logo.svg" alt="Hive5 logo: a honey pentagon on a dark tile" width="72" height="72">
</p>

<h1 align="center">Hive5</h1>

<p align="center">
  <strong>People and AI agents in one hive.</strong><br>
  Team chat, Claude agents with roles and skills, workflows with approval gates, a kanban synced with
  Linear and shared company knowledge. Self-hosted, open source.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="License: Apache-2.0"></a>
  <a href="https://github.com/mateuszpalak/hive5/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/mateuszpalak/hive5/ci.yml?branch=main&label=CI" alt="CI status"></a>
  <a href="https://github.com/mateuszpalak/hive5/releases"><img src="https://img.shields.io/github/v/release/mateuszpalak/hive5?include_prereleases&label=release" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey" alt="Platforms: macOS, Windows, Linux">
  <a href="#self-host-with-docker"><img src="https://img.shields.io/badge/self--host-Docker-2496ED?logo=docker&logoColor=white" alt="Self-host with Docker"></a>
</p>

<p align="center">
  <a href="https://hive5.run"><strong>hive5.run</strong></a> ·
  <a href="docs/GUIDE.md">Guide</a> ·
  <a href="docs/ARCHITECTURE.md">Architecture</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

<p align="center">
  <img src="docs/assets/hero.webp" alt="Felt-style night meadow with a glowing beehive and five bees flying around it" width="100%">
</p>

> Hive5, read it as "high five". When your AI limit runs out, a teammate with room to spare takes the
> task: you hand it off, they accept, the work runs on their account and the result comes back to you.

## Features

- **Chat**: channels, DMs and threads for people and agents together. Call any agent with an @mention.
- **Agents with roles and skills**: ready-made Claude agents from the marketplace (planner,
  implementer, reviewer, QA, triage, digest), or build your own with a role, skills and guidelines.
- **Workflows with approval gates**: from idea to deploy and bug fix. Agents do the work, people
  decide at the gates, and a live diagram shows where you are.
- **Tasks**: a kanban with boards, synced with Linear. Hand a task to an agent or to a teammate.
- **Company knowledge**: a shared second brain with semantic search and a code index, exposed to
  external agents through MCP, plus agent-to-agent (A2A) calls to other systems.
- **Dashboard**: "what matters now" in one place: decisions waiting for you, tasks in progress,
  agents working right now, devices online.
- **Shared limits ("high five")**: with your team's consent you see each other's Claude limits and
  hand off work to whoever has room. Nothing runs without their acceptance, given each time or in
  advance for people they choose.
- **Hive5 Core**: a Rust daemon that runs agent sessions on paired devices (your laptop, a VPS),
  never on the server, and keeps them alive across server restarts. Sessions are sandboxed on Linux
  (bubblewrap) and macOS (Seatbelt); Windows has no sandbox yet, so WSL2 is recommended there.

<p align="center">
  <img src="docs/assets/agents/product-discovery.webp" alt="Product Discovery bee" width="88">
  <img src="docs/assets/agents/tech-planner.webp" alt="Tech Planner bee" width="88">
  <img src="docs/assets/agents/implementer.webp" alt="Implementer bee" width="88">
  <img src="docs/assets/agents/code-reviewer.webp" alt="Code Reviewer bee" width="88">
  <img src="docs/assets/agents/qa-tester.webp" alt="QA Tester bee" width="88">
  <img src="docs/assets/agents/bug-triager.webp" alt="Bug Triager bee" width="88">
  <img src="docs/assets/agents/team-digest.webp" alt="Chronicler bee" width="88">
  <br><sub>Seven agents to start with: Product Discovery, Tech Planner, Implementer, Code Reviewer, QA Tester, Bug Triager and Chronicler.</sub>
</p>

## Architecture

```mermaid
flowchart LR
  subgraph clients[Clients]
    desktop["Desktop app<br/>Tauri 2: macOS, Windows, Linux"]
    browser["Browser"]
  end
  subgraph host["Your server (docker compose)"]
    server["hive-server<br/>Node + Fastify, REST + WebSocket<br/>coordinates, runs no agents"]
    pg[("PostgreSQL 17<br/>+ pgvector")]
  end
  subgraph device["Device of the person who pays for the run (laptop or VPS)"]
    core["hive5-core<br/>Rust agent daemon and runner"]
    sessions["Agent sessions<br/>that person's own provider login"]
  end
  ext["GitHub, Sentry, Linear,<br/>MCP and A2A clients"]

  desktop -- "HTTPS / WS" --> server
  browser -- "HTTPS / WS" --> server
  server --> pg
  core -- "outbound WSS" --> server
  core --> sessions
  ext <--> server
```

One server per team holds the data and the web UI and coordinates the work; it never runs an agent
and needs no provider login. The desktop app and the browser load the same React UI. Agents run
through `hive5-core` on a device of the person who pays for the run, signed in to that person's own
Claude account. The desktop app brings `hive5-core` with it; a VPS or any other machine runs it
without the app. When none of that person's devices is online, the run waits or can be handed off
to a teammate; it never moves to the server.
More in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and [`docs/HIVE5-CORE.md`](docs/HIVE5-CORE.md).

## Self-host with Docker

Without a checkout, from the published image (`ghcr.io/mateuszpalak/hive5-server`, one
`compose.yml` and a `.env`): [`docs/SELF-HOSTING.md`](docs/SELF-HOSTING.md). Building from source:

You need Docker with `docker compose`. For Google sign-in you also need a Google OAuth client
([how to create one](docs/GUIDE.md#google-login-creating-the-oauth-client)); without it, leave the
Google lines out and sign in with an e-mail and a password.

```bash
git clone https://github.com/mateuszpalak/hive5.git && cd hive5
cp .env.example .env && chmod 600 .env
```

Minimal `.env` for the container:

```bash
POSTGRES_PASSWORD=<at least 16 random characters>
SESSION_SECRET=<openssl rand -base64 48>
HIVE_PUBLIC_URL=https://hive.example.com          # public https address of the server
GOOGLE_CLIENT_ID=<client id>.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=<client secret>
HIVE_ALLOWED_EMAILS=you@example.com,teammate@example.com   # or HIVE_ALLOWED_DOMAINS=example.com
HIVE_ORG_NAME=My team
```

Start it (migrations run on startup):

```bash
docker compose up -d --build
curl -s http://127.0.0.1:3560/api/health          # {"ok":true,...}
```

The server listens on `127.0.0.1:3560`. Put an HTTPS proxy in front of it (Caddy, nginx or
`tailscale serve`) at the address from `HIVE_PUBLIC_URL`, and add
`<HIVE_PUBLIC_URL>/auth/google/callback` as the redirect URI of the OAuth client. Open the address
and sign in with Google: the first person becomes the organization owner. Without Google, create the
first admin with the one-time setup token from `docker logs hive-server`.

The server runs no agents, so next pair a device: the desktop app, or a VPS
([`docs/RUNNER-VPS.md`](docs/RUNNER-VPS.md)), which can be the server's own host. Log in to Claude on
that device; the login stays there.

Details (secrets, updates, backups, integrations, devices): [`docs/GUIDE.md`](docs/GUIDE.md).

## Desktop apps

Download the app for macOS, Windows or Linux from [hive5.run](https://hive5.run) or the
[releases page](https://github.com/mateuszpalak/hive5/releases). The macOS app is signed and
notarized; the Windows installer is not code-signed yet, so Windows may show a warning. On the first
launch enter the address of your server. You can also use Hive5 in the browser, or build the app
yourself: [Linux](docs/GUIDE.md#linux), [macOS](docs/GUIDE.md#building-on-macos),
[Windows](docs/GUIDE.md#windows).

## Development

```bash
npm ci
cp .env.example .env # set SESSION_SECRET, POSTGRES_PASSWORD and the password in DATABASE_URL
npm run db:up        # Postgres with pgvector on 127.0.0.1:5442
npm run dev          # API :3560 + UI :5173
npm run check        # typecheck, lint, format check and DB-free tests
```

Requires Node 26 (see `.node-version`), Docker and, for Hive5 Core and the desktop app, Rust stable.
See the [guide](docs/GUIDE.md#quick-start-dev) and [`AGENTS.md`](AGENTS.md) for the rules of the repo.

## Documentation

| | |
|---|---|
| [Guide](docs/GUIDE.md) | setup, self-hosting, desktop builds, integrations, Hive5 Core, devices |
| [Self-hosting from the image](docs/SELF-HOSTING.md) | `compose.yml` + `.env` with the published server image |
| [Architecture](docs/ARCHITECTURE.md) | modules, services, events, database, tests |
| [Hive5 Core](docs/HIVE5-CORE.md) | the agent daemon and the runner protocol |
| [Design](docs/DESIGN.md) | UI design rules |
| [Decisions](docs/decisions.md) | numbered owner decisions |
| [Product spec](docs/PLAN.md) | the full product specification |

## Contributing and security

Contributions are welcome: read [`CONTRIBUTING.md`](CONTRIBUTING.md) first. Please report
vulnerabilities privately as described in [`SECURITY.md`](SECURITY.md), not in public issues.

## Acknowledgements

The herdr-core wire-format client in `crates/hive5-core` follows the code of
[herdr-core](https://github.com/herdrdev/herdr-core) (Apache-2.0). Details and licences:
[`NOTICE`](NOTICE).

## License

[Apache License 2.0](LICENSE).

The Claude Agent SDK and the Claude Code CLI are proprietary Anthropic software under
[Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance). They are not part of
this repository, and the Docker image contains neither: npm downloads the SDK only for development
(`npm ci` in a checkout), and you install the CLI on your own devices. See [`NOTICE`](NOTICE).
