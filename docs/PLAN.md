# Hive5: plan and specification (v1)

Hive5 is a multi-user web application for a team of people and AI agents. It covers the whole delivery process:
discovery → product requirements → planning → implementation → code review → tests → deploy → monitoring → automatic bug handling.

Inspirations (ideas/patterns only: **we do not copy a noncommercial project code**, it is licensed PolyForm Noncommercial; herdr is Apache-2.0):
- a noncommercial project: Claude login through the CLI (`claude auth login --claudeai`, a separate `CLAUDE_CONFIG_DIR` per account), reading limits (Agent SDK `usage_EXPERIMENTAL...` → `rate_limits.five_hour/seven_day...` + `rate_limit_event`), plugin manifests, skills (Agent Skills `SKILL.md`), channels with a leader and delegation, memory with FTS5, routines, a workflow graph with approval nodes. Documents: a noncommercial project's `docs/architecture/*.md`, `docs/plugin-distribution.md`.
- herdr-core: a runtime of persistent terminals for agents (JSON-RPC over a unix socket, `schema/hc.openrpc.json`), working/blocked/done statuses. Only an inspiration for our own Hive5 Core (§4b), no integration.
- herdr-app: UI patterns: an agent sidebar with status (Working / Blocked = needs you / Done / Idle), "peek", marking as "seen".

## 1. Technology stack

| Layer | Choice | Why |
|---|---|---|
| Architecture | **central server** (Docker on the team server) + **Tauri 2 desktop client** (macOS/Windows/Linux; later iOS/Android from the same UI code) | a shared team chat needs a server; Tauri 2 = one UI codebase for desktop and mobile |
| Runtime | Node 26 (mise), TypeScript, npm workspaces | already on the server; Node 26 runs TS natively (type stripping) |
| Backend | Fastify 5 + `@fastify/websocket`, zod | fast, simple, WS for realtime |
| DB | **PostgreSQL 17** (Docker) + `postgres` (porsager) + own SQL migrations per module; full-text `tsvector` (`simple` configuration + unaccent, PL/EN content); `pgvector` prepared for semantic search | many concurrent users, LISTEN/NOTIFY, scaling |
| Client | React 19 + Vite + Tailwind 4, TanStack Router + Query, wrapped in **Tauri 2** (`apps/desktop`, Rust). The UI in `apps/web` must also work in a browser (dev, e2e tests) and in a mobile view (responsive layout) | |
| Desktop login | the "Sign in with Google" button opens the system browser → the server does OAuth → redirect to the deep link `hive5://auth?code=…` (plugin `tauri-plugin-deep-link`) or a loopback fallback `http://127.0.0.1:<port>` → the client exchanges the one-time code for a session token (Bearer, stored in `tauri-plugin-store`/keyring). The first launch asks for the server address (pre-filled from `VITE_HIVE_DEFAULT_SERVER_URL` at build time, e.g. `https://<host>.<tailnet>.ts.net:10000`) | Google does not allow OAuth in a webview |
| Native features | system notifications (`tauri-plugin-notification`) for mentions, DMs and approval gates, unread badge, tray, optional autostart, app auto-update (`tauri-plugin-updater`) | |
| Diagrams | `@xyflow/react` (React Flow) | workflow editor and live view |
| Kanban | `@dnd-kit` | |
| Knowledge editor | markdown (textarea + `react-markdown` preview) | |
| Agents | `@anthropic-ai/claude-agent-sdk` + the `claude` CLI | as in a noncommercial project; login with the user's subscription |
| Knowledge protocol for agents | MCP (`@modelcontextprotocol/sdk`), the "hive" server | every agent (also external ones, e.g. Claude Code in a terminal) reads/writes knowledge |
| Auth | Google OAuth 2.0 / OpenID (own implementation on fetch), sessions in an httpOnly cookie | |

Repository structure:
```
apps/server        # Fastify, domain modules, workflow/automation engine, plugin runtime (Dockerfile)
apps/web           # React UI (runs in the browser and inside Tauri)
apps/desktop       # Tauri 2 (src-tauri/), loads the built apps/web; configuration for future iOS/Android
docker-compose.yml # postgres (pgvector/pgvector:pg17) + hive-server
packages/contracts # shared types/zod (API, WS events, plugin manifest)
packages/plugin-sdk# interfaces for plugins (provider, integration)
plugins/<slug>/    # built-in plugins: claude, github, linear, sentry (each with manifest.json + semver)
catalog/           # marketplace content: agents/, skills/, workflows/, automations/, guidelines/
data/              # (gitignored, in dev; a volume in Docker) users' CLAUDE_CONFIG_DIR configurations, workspaces
```

Backend modules are **auto-registered**: `apps/server/src/modules/<name>/index.ts` exports `register(ctx)`; migrations live in `modules/<name>/migrations/NNN_*.sql`. Frontend: `apps/web/src/modules/<name>/` exports routes and navigation items through `import.meta.glob`. This way modules are developed independently.

The `ctx` context provides: `db`, `bus` (internal events + WS broadcast to authorized users), `services` (cross-module service registry, typed in `packages/contracts`), `auth` (guards), `config`, `plugins`.

## 2. Identity, organizations, projects
- Google login (scopes `openid email profile`). Allow list: `HIVE_ALLOWED_EMAILS` / `HIVE_ALLOWED_DOMAINS`. The first user to log in = the organization owner.
- `ALLOW_DEV_LOGIN=1`: test login with an e-mail address without Google (dev/tests only).
- Many people logged in at the same time, presence (online/away) through WS.
- Organization → many **projects** (GitHub repo, Linear project, Sentry project, project rules). Roles: owner / admin / member.

## 3. Chat (like a chat app)
- Public and private channels (members), private messages (1:1 and group DMs), threads (reply), reactions, @mentions of people and agents, edit/delete, unread, search (Postgres full-text), realtime through WS, typing indicator.
- Agents are members of channels and DMs. An `@agent` mention or a DM to an agent starts its turn; the reply is streamed into the chat.
- Action on a message/thread: **"Create task from conversation"**: the task gets the transcript (the message or the whole thread) as context; optionally assigned to an agent/workflow right away. Action **"Save to knowledge"**.

## 4. Agents
- Agent definition: name, avatar, role/description, traits (persona), system instructions, model, assigned skills, assigned apps (integrations/MCP), permissions (read-only / ask-first / full), knowledge scope (org/project), author, version, source (marketplace or custom).
- Agent status (herdr pattern): `working` / `blocked` (waiting for a person) / `done` / `idle`, shown in the agent sidebar.
- Running: Claude Agent SDK with the `CLAUDE_CONFIG_DIR` **of the user on whose behalf the agent acts** (the caller or the automation owner). Hive tools provided as in-process MCP: `search_knowledge`, `write_knowledge`, `remember`, `recall`, `create_task`, `update_task`, `post_message`, `request_approval`, plus tools from installed apps (github/linear/sentry). Skills materialized into `.claude/skills/<name>/SKILL.md` in the agent's workspace. Org + project rules (guidelines) injected into the instructions.
- Programming tasks: workspace = a git worktree of the project repo in `data/workspaces/<task>`.

## 4a. Runners: where an agent runs (the server or the user's device)
- The **Runner** abstraction: every agent run (chat turn, workflow step, automation) has a `runnerTarget`: `server` | `device:<deviceId>` | `my-device` (any online device of the caller). Without a choice for the start the payer's preferred device decides (Settings → Devices, the only default, D60 / D65); a single start (agent page, task, handoff acceptance) may pick one of the payer's devices; unattended starts use the workflow's or automation's "Where to run".
- **Server runner**: a process in the server container (works after the laptop is closed).
- **Local runner** (in the Tauri desktop app, as a Node/Bun sidecar): registers the device (name, OS, owner, device token), keeps a WS to the server (`/ws/runner`), receives `run.start/steer/interrupt` jobs, runs them with the local Claude Code (Agent SDK, the user's local login and limits) on local repositories (project → local path mapping in the device settings), streams events back in THE SAME format as the server runner. Hive tools (knowledge, tasks, chat) are available locally through the server's remote MCP `/mcp` with a token.
- Permissions: the device's owner may run on it; they may share it with selected people/agents. Device list and online status in Settings.
- When the device is offline: the run is in the `waiting_for_runner` state; it can be resumed when the device is back or moved to the server.
- v1 (current pass): runner contract + server runner + device registry and the `/ws/runner` protocol; the local runner in the desktop app is the next pass.

## 4b. Hive5 Core: our own agent runtime (instead of herdr-core)
- A Rust daemon (`crates/hive5-core`, binary `hive5-core`), modeled on herdr-core's ideas (Apache-2.0): persistent sessions that survive a client disconnect and an app restart; JSON-RPC 2.0 over a unix socket (Windows: named pipe) + `hive5-core connect` (stdio), OpenRPC schema in the repo; event stream with `seq` and replay after reconnect.
- Session kinds: `agent` (Claude Code CLI in stream-json mode, transcript saved, resume through `--resume`, steer/interrupt, working/blocked/done/idle/error statuses derived from the stream) and `terminal` (PTY, screen as text, live attach/observe, takeover by a person).
- Tool approval requests (ask-first mode) are reported as `blocked` with the request content; the client (Hive5 server / desktop) answers allow/deny.
- Runner mode: `hive5-core runner` connects to the Hive5 server (`/ws/runner`, device token), runs `run.start/steer/interrupt` as sessions and streams events in the server format. Hive5 tools (knowledge, tasks, chat) through the remote MCP `/mcp`.
- Desktop: `hive5-core` bundled as a Tauri sidecar (built per platform in CI), started with the app; pairing the device with the account in one click; project → local repo path mapping; uses the user's local Claude Code login and their limits.
- Server: the server runner also uses Hive5 Core (sessions survive a Hive5 server restart), with every session isolated (a separate system user / namespace, a clean environment without server secrets).

## 5. User account: Claude/Codex as a provider plugin
- Settings → "AI accounts": connect Claude (flow as in a noncommercial project: `claude auth login --claudeai` with the URL captured through `BROWSER`, the user pastes the code; a separate `data/users/<id>/claude`), log out, status, **limits** (5h window, 7 days, opus/sonnet: % used + reset), read cache 4 min + backoff.
- A provider is a plugin (`plugins/claude`) with its own version, updated independently of the app. Codex: plugin `plugins/codex` (PLQ-427, D29): `codex app-server`, login with a ChatGPT account through a device code, in Hive5 Core sessions `agent.provider = "codex"`.

## 5a. Shared limits in the team and handing off work
- Every user can **allow their Claude limits to be shown** to the team in the settings (off by default; levels: nobody / selected people / the whole organization). The "Team limits" view: per person the 5h / 7 day windows (% used, reset), device status (online/offline), whether they accept jobs.
- **Handing off execution**: on a task, a conversation with an agent, a workflow step or a run that did not start because of an exhausted limit, the action "Hand off…" → pick a person with free limit (sorted by available limit, the best candidate suggested). The person gets a request (in-app/desktop notification, DM) with the context and the estimated scope; they **accept / decline** (optionally: choose a device or the server, a max turns/time limit).
- After acceptance the work runs **on that person's Claude account and (optionally) device**: the run has `executorUserId` ≠ `requesterUserId`; results, transcript and artifacts reach the requester and the team as usual. The executor sees what happens on their account and can stop it at any time.
- Permissions: the executor gets no access to the requester's private data beyond the handed-off context; the agent works with the requester's + project knowledge scope, but tools/integrations need the executor's consent. Audit of who, to whom, when, how much was used.
- Option "Automatically accept jobs from…" (selected people, up to a limit threshold, e.g. when I have >50% of the 5h window free). Automatic fallback: when a limit is exhausted the system proposes a handoff itself.
- **Team collaboration: "shared agent, the caller pays"** (PLQ-414):
  - One agent = one identity, role and settings for the whole team (no copies per person).
  - **Agent memory**: entries saved since this change are **shared with the team**: everyone who called the agent themselves reads and extends them (chat, task, manual run, their own workflow). Entries from before the change (written in the owner's runs) **stay private to the agent's owner** (the migration marks them as `owner`); the owner can share selected ones with "Share with team" in the "Agent memory" card on the agent page. Other people's runs see only shared entries (+ their own personal memory); the owner's runs see everything. The agent's private knowledge (the `agent` scope in Knowledge) stays only for the owner's runs. Webhooks, events and other people's automations get no agent memory (§15.1 p.3b).
  - **DM**: every person has their own private conversation with the agent (a separate DM channel) and pays with their own Claude limit. The content of DM runs (prompt, transcript, tool results) is visible only to the conversation participants, **admins included: they do not see it**; admins see only usage and cost (per run and per person). Admins see channel runs as before.
  - **Channel / thread**: the person who called the agent pays: the author of the @mention or of the thread reply (in an agent → agent chain: the person at the start of the chain). Everyone in the channel pays for their own calls.
  - **No silent fallback**: when the payer has no connected account or an exhausted limit, the agent does not start on someone else's account. The limit is checked before the start from the last limit reading, on the server (Agent SDK, Hive5 Core) and **on the payer's own device** (runner), and after a CLI error. In chat the reply says what happened and the caller gets "Hand off…"; after acceptance the executor's reply goes to the same conversation/thread with the note "on the limit of: <executor>".
  - **Workflow**: started manually: the person who started it pays; started **by an event, a schedule or a webhook** (also through an automation): the **workflow author** pays, never the organization owner. Such a start gives no owner authority when the author is not the one who set the trigger. When the author has no account or limit, the agent step **waits** (status "waiting") with a "Hand off…" offer; after acceptance the step starts on the executor's account. An author outside the organization → the step fails (with no fallback to anyone else). A workflow started by an agent is paid by the person behind the agent, otherwise by the author.
  - **Automations**: an agent action: the automation owner; a handed-off step / job: the executor.
  - **Visibility**: next to the agent's reply in chat "on the limit of: <person>", on the run page "On the limit of: …", in the agent's run history and in usage (per run and "On whose limit", per person; visible to the agent's owner and admins, everyone sees their own usage). The payer rule is in one place (`resolveRunPayer`, `packages/contracts/src/payer.ts`) and does not depend on the structure of conversations (DM tabs, threads).

## 6. Marketplace and plugins
- Item kinds: **agent, skill, app (integration), workflow, automation, guideline (rules), provider**.
- Every item has a manifest `{ kind, slug, name, version (semver), description, author, icon, category, dependencies: {skills, apps}, ... }` and is installed/uninstalled/updated **independently** (`installations` table per org with the version; "Update available" when the catalog has a higher version; changelog). Versions are immutable, SHA-256 hash of the content.
- Code plugins (provider/app) loaded dynamically from `plugins/<slug>/<version>`, without restarting the app.
- Users create their own: skills (SKILL.md editor), agents (form: role, traits, skills, apps), workflows (diagram editor), automations, rules; they can publish them to the organization's marketplace.
- Starter catalog (minimum): agents *Code Reviewer* (skills: review-checklist, security-review; app: GitHub, fetches the PR diff, posts a comment), *Product Discovery*, *Tech Planner*, *Implementer*, *QA/Tester*, *Bug Triager*; skills for each; rules: TypeScript, Python, Go, Ruby, Rust, Git/PR; workflows: *Feature delivery* (requirements → [gate] → plan → [gate] → implementation → review → tests → [gate] → deploy), *Bugfix from Sentry*, *Code review PR*; automations: "New Sentry error → task + bugfix workflow", "New PR → Code Reviewer", "Daily digest at 9:00".

## 7. Tasks and kanban
- A kanban board per project (Backlog / Todo / In progress / In review / Done; configurable columns), drag&drop, assignment to a person or an agent, labels, priority, links to conversations, artifacts, workflow runs.
- Linear integration: after the app is installed, Linear issues appear on the board (two-way status sync, webhook + periodic pull), marked with their source.
- A task from a conversation (§3) keeps the context.

## 8. Workflows with approval gates
- A graph of nodes: `agent` (agent + an instruction with `{{variables}}`), `approval` (gate: who approves, acceptance criteria, required artifacts), `condition`, `action` (integration action, e.g. github.comment, linear.update), `human_task`, `start`/`end`. Edges with conditions. Definitions are versioned.
- Started with context (task, conversation, artifacts). Durable engine (step state in the DB, resumable after a restart).
- **Live diagram** (React Flow): color/state of every node (pending/running/blocked/succeeded/failed/skipped), the step's log and output, an Approve/Reject button (with a comment) on the gate, a notification in chat and in the UI for the approvers.

## 9. Automations / routines
- Trigger: schedule (cron/daily/weekdays/interval), integration webhook (github.pull_request, sentry.issue, linear.issue), internal event (task.created, message with a phrase).
- Action: run an agent with an instruction, run a workflow, create a task, send a message. Run history. "No changes" does not spam.
- Monitoring loop: Sentry webhook → task "Verify the cause and fix" → bugfix workflow.

## 10. Knowledge: the organization's "second brain"
- Scopes: **organization**, **project**, **user's private** (personal memory), **agent memory**.
- Document types: note, product requirement (PRD), technical decision (ADR), acceptance criteria, rules (guidelines), workflow artifact; tags, links between documents, version history, author (person/agent).
- Postgres full-text search; visible to all people and agents according to scope; changes broadcast in realtime.
- MCP server `hive` at `/mcp` (streamable HTTP, token per user): exchanging knowledge with any MCP-compatible agent. (A2A: the next iteration.)
- Memory: `remember`/`recall` per user and per agent; the user's findings injected into the context of agents acting on their behalf.
- Code (v3): project repositories can be indexed (an admin turns on each repository separately in **Knowledge → Code**; a project's new main repository is indexed by default, D36): a shallow copy of the branch on the server, chunks at declaration boundaries, full-text + vectors, incrementally by blob SHA (schedule, PR merge, manually); `search_code`/`read_code` tools for agents and MCP. Chat and local copies on devices are not indexed in Knowledge.

## 11. Integrations v1
- **Claude** (provider plugin), **GitHub** (PAT/App token per org; fetching a PR and its diff, comment/review, PR webhooks), **Linear** (API key; task sync, webhook), **Sentry** (auth token + issue webhook → automation). More integrations = new app plugins.
- No integration with herdr-core; our own **Hive5 Core** instead (§4b).

## 12. Deployment
- `docker compose` (project `hive`): `hive-postgres` (volume, no port exposed on the host or only 127.0.0.1:5442) + `hive-server` (127.0.0.1:3560, volume `hive-data` for plugin data/CLAUDE_CONFIG_DIR/workspaces; the image contains the `claude` CLI and git). On a host where the session lacks the `docker` group, Docker is reached through `sg docker -c '…'`. Do not touch containers, volumes or ports that are not Hive5's.
- `tailscale serve --bg --https=10000 http://127.0.0.1:3560` → `https://<host>.<tailnet>.ts.net:10000`.
- Desktop: `npm run desktop:dev`, `npm run desktop:build` → packages (.deb/.AppImage on Linux; on macOS built on the user's Mac, instructions in `docs/GUIDE.md`). Building Tauri on Linux needs `libwebkit2gtk-4.1-dev` etc. (the user installs them with sudo).
- Google OAuth redirect: `https://<host>.<tailnet>.ts.net:10000/auth/google/callback`.
- `.env`: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `HIVE_BASE_URL`, `HIVE_ALLOWED_EMAILS`, `SESSION_SECRET`, `HIVE_DATA_DIR`.

## 13. Quality
- Tests: vitest (unit tests for the workflow engine, permissions, plugins, auth), e2e smoke test (dev-login → channel → message → task from conversation → workflow with a gate).
- `npm run build`, `npm run typecheck`, `npm test` must pass.

## 14. Dashboard: "what matters now"
- The app's start page (first navigation item, also on mobile). Personalized for the logged-in person, updated live (WS).
- **Needs your decision**: approval gates waiting for me, tool approval requests from agents (blocked), handoff requests (§5a), human_task tasks, mentions/DMs without a reply, with actions right from the dashboard (Approve/Reject/Open).
- **Counters and state**: open errors to fix (Sentry, with a trend), tasks per status (mine / the team's), PRs waiting for review, workflow runs in progress / blocked / failed, agents working now, automations with errors, online devices.
- **My Claude limits** + a "Team limits" summary (if shared).
- **Recent activity**: a timeline of events (deploys, finished runs, new artifacts/decisions in knowledge).
- Configurable widgets (on/off, order), project filter; every item clickable for details.

## 15. v3: ideas from an Apache-2.0 project (an Apache-2.0 project, Apache-2.0)
Analysis from 2026-11-26. an Apache-2.0 project is a self-hosted workspace for people and agents (Nostr relay, Tauri, Flutter). We take ideas, and code only while keeping the Apache-2.0 licence (NOTICE and attribution in the file). We do not take: Nostr and cryptographic keys, own git hosting, community moderation, GPU mesh.

### 15.1 To build now (v3)
State on 2026-11-26: items 1–13 are built and tested (unit tests and e2e smoke on a test instance) ✅. Deployment: `sg docker -c 'docker compose -p hive up -d --build'` (migrations at startup). Details and known limitations: README → "What's new in v3".

1. ✅ **⌘K and shortcuts**: quick switcher (channels, DMs, agents, tasks, workflows, knowledge documents, pages), ⇧⌘K new message, Alt+↑/↓ previous/next unread channel, Esc mark as read, ⌘/ shortcut list.
2. ✅ **"Remind me later"**: on a message (20 min, 1 h, 3 h, tomorrow 9:00, next week, custom date) and as a plain note. Reminders panel, snoozing, notification on time. Reminders go to the inbox and the dashboard. Only the owner sees them.
3. ✅ **Agent safeguards**:
   - (a) An agent never fills a required human approval on a gate. An approval from an agent counts as an approval of its owner and does not satisfy the requirement of an independent review of that owner's work.
   - (b) Every run (agent, workflow, automation) records its cause: a person, a schedule, a webhook, an event, another agent. Runs from a webhook or from a third party do not run with owner authority.
   - (c) The agent setting "who can call me": the owner / a list of people / all channel members / nobody.
   - (d) Owner commands in chat: `!stop` (stop the current run), `!reset` (new session), `!off` (turn the agent off).
4. ✅ **Hooks that watch the agent** (Claude Agent SDK hooks):
   - A Stop with unfinished TODOs sends the agent back to work (max. 3 times per prompt).
   - "Reply guard": a turn does not end without a reply in the chat.
   - After context compaction we inject the state again (task, criteria, TODOs).
5. ✅ **Temporary channels**: an inactivity TTL (default 7 days) for incident, PR or task channels. After the TTL the channel is archived automatically (read-only, stays in search). A counter in the channel header, "extend" in one click.
6. ✅ **Quiet notifications by default**: we notify about mentions, DMs, replies in followed threads and channels set to "everything".
   - Muting a channel and a thread, following a thread.
   - "Also send to channel" on a thread reply.
   - Automatic workflow mentions of the owner are not mentions.
   - Native notifications are held back when the user is active in the app on another device.
7. ✅ **Preview features**: `preview-features.json` (id, name, description, platforms, default). Toggles in Settings → Experimental, server-side flags per organization.
8. ✅ **Cost and tokens per agent turn**: usage and cost of every turn are recorded. A view per agent and per run for the owner and admins, a total on the dashboard.
9. ✅ **Inbox**: a dashboard tab with filters (everything, mentions, threads, needs decision, agent activity, reminders, drafts, project). Items have a stable `conversationId` and you reply in place, in the details panel.
10. ✅ **Channel templates**: type, visibility, starter document (canvas with variables), agents added automatically, pinned workflows and automations, TTL.
    - Built in: Incident, New feature, Sprint, Project (home).
    - Templates are a new marketplace item kind (`channel-template`).
11. ✅ **Channel document (canvas)**: one markdown document per channel. It has version history with restore, and a save with an expected version detects a conflict. Agents edit it through MCP tools (`canvas_get`, `canvas_set` with `expectedRevision`). It can be published to the knowledge base.
12. ✅ **Rules card on the gate and the PR**: a list of requirements (min. approvals, required roles or people, required CI checks, "no agent approval instead of a person"), the state of each and the rule's source (organization, project, workflow). The gate is locked until the card is green.
    - The card is on the gate step in the run and in the task panel; for a task linked to a GitHub PR (the PR address in the task's source) also the cards of the gates that check that PR (with a link to the PR). The card is not published to GitHub yet (check run or a PR comment: to do).
    - CI checks check only a commit or a PR from a trusted source: the node configuration, a verified webhook or a PR linked to the task. Without such a target a check from organization or project rules waits (an admin can override it by approving the gate).
13. ✅ **Readable agent work log**: rows in the format action, object, result ("Edited `src/pay.ts` +12 −3", "Ran tests: 2 failures"), updated in place. Errors highlighted, reads and searches collapsed, a "raw log" toggle.

### v3 migrations and foundations
Migration number reservations (files `NNN_<module>_<description>.sql`, every module only in its own range):

| Module | Numbers | Scope of changes |
|---|---|---|
| core | 002 (used: `org_feature_flags`), 003–009 | preview feature flags; reserve for core changes |
| chat | 103–109 | channel TTL and archiving, notification levels, following and muting threads, "Also send to channel", reminders |
| agents | 205–209 | run cause, "who can call me", `!off`, usage and cost per turn, activity rows |
| marketplace | 301–304 | the `channel-template` kind (CHECK in `installations` and `marketplace_org_items`) |
| tasks | 402–409 | reserve |
| workflows | 503–509 | run cause, gate rules card |
| automations | 604–609 | run cause |
| dashboard | 880–889 | inbox state (read, done) |
| canvas | 890–899 | channel document and its versions |

Foundations already in the repo:
- Shared v3 types in `packages/contracts`: `reminders.ts`, `chat-v3.ts`, `agents-v3.ts`, `gates.ts`, `canvas.ts`, `channel-templates.ts`, `inbox.ts`, `features.ts` and optional v3 fields in the domain files (`agents.ts`, `runs.ts`, `chat.ts`) (e.g. `provenance`, `invocationPolicy`, `ttlDays`, `notificationLevel`). The `channel-template` kind is in `MARKETPLACE_KINDS_V3`. It goes into `MARKETPLACE_KINDS` together with marketplace migration 301.
- Skeletons of the `canvas` modules (server `/api/canvas` and web), discovered automatically.
- Preview features: `preview-features.json` (Inbox `inbox`, Channel document `channel-canvas`), `GET /api/features`, `PUT /api/me/features/:id`, `PUT /api/orgs/:orgId/features/:id` (admin), the `features` service on the server, in the web app `useFeature(id)` and `<FeatureGate>`, the Settings → Experimental card. The other 15.1 items are stable, without a flag.
- Dependencies: `cmdk` (MIT, the ⌘K palette) and `diff` (BSD-3-Clause, comparing document versions and the +/− stats in agent activity).

### 15.2 Later
- "Core" agent memory (a note injected at start, `[[slug]]` links, a graph with orphans).
- Device pairing through QR + SAS.
- Agents through ACP (Codex, Goose, OpenCode) in Hive5 Core.
- "Kickoff" onboarding (detecting runtimes and an agent greeting on #welcome).
- "Discussed in" (backlinks from channels to tasks, PRs and documents).
- Context preview before sending to an agent.
- An agent asks for a channel or a resource, and the owner approves.
- Agent snapshots and cards.
- One-off JSON jobs for Hive5 Core.
- Agent presence lease (online / offline / unknown).
- Sessions per thread and grouping of mentions.
- Bigger topics:
  - an information flow broker (an agent that saw a private channel does not write more widely);
  - time-limited, scoped agent permissions;
  - audit with a hash chain and export;
  - mobile offline-first with an outbox and a push gateway;
  - voice huddles with agents;
  - forum and RFCs;
  - many organizations in the bar on the left.
