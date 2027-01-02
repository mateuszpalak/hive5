# Hive5 owner decisions

Numbered, dated decisions of the product owner. They are normative: code, docs and agents follow
them (see `AGENTS.md`). Entries are **append-only**: a change of mind is a new entry that says
"Supersedes Dn", and the old entry only gets a "Superseded by Dm" line.

D1–D21 were reconstructed on 2026-11-29 (PLQ-417) from `docs/PLAN.md`, `docs/ARCHITECTURE.md`,
`docs/DESIGN.md`, `docs/HIVE5-CORE.md`, the git history and merged PR descriptions. Their date is
the day the decision landed on `main`.

Format of an entry: **context** (why it came up), **decision** (the rule), **consequences** (what
follows in code and product), **links**.

## Index

| # | date | decision |
|---|---|---|
| [D1](#d1) | 2026-11-26 | Name Hive5, pentagon brand |
| [D2](#d2) | 2026-11-26 | Central server + Tauri 2 (Rust) desktop client, one web UI |
| [D3](#d3) | 2026-11-26 | Own Rust agent runtime Hive5 Core instead of herdr-core |
| [D4](#d4) | 2026-11-26 | Modular monolith: auto-registered modules, typed services, migration ranges |
| [D5](#d5) | 2026-11-26 | Agent safeguards: an agent never replaces a required human approval |
| [D6](#d6) | 2026-11-26 | Borrowed projects: ideas vs code by licence |
| [D7](#d7) | 2026-11-27 | Workflow gates are decided only on their run page |
| [D8](#d8) | 2026-11-27 | CORS allows every method the desktop app uses |
| [D9](#d9) | 2026-11-27 | Shared agent, the caller pays; no silent fallback |
| [D10](#d10) | 2026-11-27 | Agent memory: new entries shared, old ones private to the owner |
| [D11](#d11) | 2026-11-27 | DM privacy: admins see usage and cost, never content |
| [D12](#d12) | 2026-11-27 | herdr integration, opt-in per device, both directions |
| [D13](#d13) | 2026-11-28 | herdr core (`hc`, the Herdr app) is the primary herdr target |
| [D14](#d14) | 2026-11-27 | A mentioned agent answers a DM as a guest; DM membership is identity |
| [D15](#d15) | 2026-11-28 | Design: state in a chip, amber only for "waiting on a person", three control heights |
| [D16](#d16) | 2026-11-28 | Lessons: owner → shared, anyone else → suggestion |
| [D17](#d17) | 2026-11-28 | Tool approvals in chat: who decides, what others see, hold-to-confirm |
| [D18](#d18) | 2026-11-28 | Channel router without @mention is opt-in, off by default |
| [D19](#d19) | 2026-11-28 | Limit pause at 95 % and the agent chain brake (6 runs / 15 %) |
| [D20](#d20) | 2026-11-28 | Copyleft source: ideas only; MIT source: code with attribution |
| [D21](#d21) | 2026-11-27 | Post-merge verification PR after merges without CI |
| [D22](#d22) | 2026-11-29 | Agent governance: AGENTS.md, CLAUDE.md and this register |
| [D23](#d23) | 2026-11-29 | Desktop updates are served through the Hive5 server proxy |
| [D24](#d24) | 2026-11-29 | Closed error codes on the wire (HTTP API and Hive5 Core) |
| [D25](#d25) | 2026-11-29 | "Always allow…": permission rules from a tool approval |
| [D26](#d26) | 2026-11-29 | Hive5 Core frames are validated against a Rust-generated schema |
| [D27](#d27) | 2026-11-29 | Typed Tauri commands; no generic daemon passthrough from the webview |
| [D28](#d28) | 2026-11-29 | Agent results are reviewed by version; commit only after acceptance |
| [D29](#d29) | 2026-11-29 | Codex is the second agent provider, driven by `codex app-server` |
| [D30](#d30) | 2026-11-29 | Decision requests and scoped decision tokens |
| [D31](#d31) | 2026-11-29 | Restarts wait for "Continue"; Claude Code CLI conversations are imported read-only |
| [D32](#d32) | 2026-11-29 | Autonomy levels Ask / Auto / Full with scoped overrides; stops always win |
| [D33](#d33) | 2026-11-29 | Stop rules: dangerous commands always wait for a person |
| [D34](#d34) | 2026-11-29 | Line comments reach the agent through the composer |
| [D35](#d35) | 2026-11-29 | "Plan first": read-only until a person approves the plan |
| [D36](#d36) | 2026-11-29 | Project model: project = product, boards = streams of work, 0..N repositories |
| [D37](#d37) | 2026-11-29 | Hive5 Core is `hive5-core` everywhere, no backward compatibility |
| [D38](#d38) | 2026-11-29 | herdr sessions are interactive in Hive5: live view and the owner's typing |
| [D39](#d39) | 2026-11-29 | Hive5 is licensed under Apache-2.0 |
| [D40](#d40) | 2026-11-29 | The chain brake's 15 % rule counts the window of the agent's provider |
| [D41](#d41) | 2026-11-30 | Org invites from Settings; removed members stay out |
| [D42](#d42) | 2026-11-30 | The app speaks English and Polish; English is the base and default |
| [D43](#d43) | 2026-11-30 | Going public: copyright holder, conduct reports, squashed history, third-party SDK (publishing on hold) |
| [D44](#d44) | 2026-11-30 | One left sidebar: named sections with the active section's sub-items nested below, collapsible to icons |
| [D45](#d45) | 2026-11-30 | Polish: an agent is not a person, the plural is "agenty" |
| [D46](#d46) | 2026-11-30 | The herdr integration is experimental: opt-in in Settings → Experimental, off by default |
| [D47](#d47) | 2026-12-01 | The landing page is dark-only |
| [D48](#d48) | 2026-12-01 | Runners on a VPS: one-time admin tokens, the device belongs to the admin |
| [D49](#d49) | 2026-12-01 | Landing page languages are separate URLs, no automatic language redirect |
| [D50](#d50) | 2026-12-01 | First run: connect, run locally or on a VPS; first admin by e-mail + password with a one-time setup token |
| [D51](#d51) | 2026-12-01 | Tailscale integration for "Add VPS": opt-in per org, admin only, secret sealed on the server, one-time short-lived tagged auth keys |
| [D52](#d52) | 2026-12-02 | Code review with another model than the author: "different from the author" rule, per-provider limits, one payer |
| [D53](#d53) | 2026-12-02 | Agent isolation: native sandbox everywhere first, containers as an opt-in runner mode later |
| [D54](#d54) | 2026-12-02 | External workspace tools (herdr, Orca, Rex) share one adapter layer and the D12/D46 rules; each is its own experimental feature, off by default |
| [D55](#d55) | 2026-12-02 | Agent network allowlist on by default; Hive5's own tools through a pinned MCP origin |
| [D56](#d56) | 2026-12-02 | Network access per agent: narrow freely, widen only where the org admin permits |
| [D57](#d57) | 2026-12-03 | "Decide and report" for very long flows: the agent picks its recommended option, people review and change it on a click |
| [D58](#d58) | 2026-12-03 | Merging a pull request and pushing to the default branch are stop rules |
| [D59](#d59) | 2026-12-03 | The sidebar lists only sections; a section's sub-pages and views are tabs on its screen (Chat and Tasks keep their entity lists) |
| [D60](#d60) | 2026-12-03 | Agents run only on the payer's own runners; the server coordinates and syncs |
| [D61](#d61) | 2026-12-03 | No right sidebar: secondary content lives on the page, in a "…" menu or a dialog; the workflow editor keeps its own panel |
| [D62](#d62) | 2026-12-03 | The Dashboard's Inbox tab counts unread items plus the ones still waiting for me |
| [D63](#d63) | 2026-12-04 | One form pattern: actions in the header, one primary, Delete in "…", a leave guard, no shortcut hints |
| [D64](#d64) | 2026-12-04 | Setup without copying secrets: SSH from the desktop app is the trust anchor, a setup link as fallback, pairing and provider login without a pasted secret |
| [D65](#d65) | 2026-12-04 | One default for where a person's runs go: the preferred device; a device is chosen only per start |
| [D66](#d66) | 2026-12-04 | Run content belongs to its participants; work is split by project, knowledge stays shared |
| [D70](#d70) | 2026-12-04 | The conversation looks like a calm AI chat app: bubbles by default, neutral fills, a header pill, one composer field |
| [D72](#d72) | 2026-12-05 | A chat layout saved as Flat before the appearance had a version moves to Bubbles once |
| [D73](#d73) | 2026-12-05 | The landing page follows the app's design language |
| [D74](#d74) | 2026-12-05 | Members install from the Marketplace and create their own items |
| [D75](#d75) | 2026-12-05 | The conversation header has a Members button; DMs have no details dialog |
| [D76](#d76) | 2026-12-05 | First-run onboarding; every user ends it with a project |
| [D77](#d77) | 2026-12-05 | "What's new" after an update: release notes in the repo, one app version, shown once per person per version |
| [D113](#d113) | 2026-12-14 | Design v2: the Hive5 design system, Inter and JetBrains Mono, cool neutrals, the geometric agent bee and a rail plus section panel shell |
| [D114](#d114) | 2026-12-14 | Empty states use the v2 icon pattern; plush bees only on sign-in, first run, onboarding, the desktop pet and the splash |

---

<a id="d1"></a>
## D1 (2026-11-26) Name Hive5, pentagon brand

- **Context:** the app was renamed from "Hive" to Hive5 (repo `mateuszpalak/hive5`); the old
  hexagon logo no longer matched the name.
- **Decision:** the product is **Hive5**. The logo is a **pentagon** (five sides): same gold
  gradient and dark squircle, used for the app icon (desktop, Android, iOS), the favicon /
  notification icon and the in-app `Logo.tsx`. The visual world is honey gold, plush felt bees and
  warm paper neutrals.
- **Consequences:** icons are regenerated with `tauri icon` from one source; new brand surfaces
  (splash, landing, mascots) use the pentagon and the plush bees.
- **Links:** commit `e7c68e7` (rename), PR #1, PR #2, PR #3, PR #4.

<a id="d2"></a>
## D2 (2026-11-26) Central server + Tauri 2 (Rust) desktop client, one web UI

- **Context:** a shared team chat with agents needs one server; people also want a native app and,
  later, mobile.
- **Decision:** a **central server** (Fastify + PostgreSQL in Docker on the team server, exposed through
  Tailscale) and a **Tauri 2 desktop client** (Rust shell) that loads the same React UI as the
  browser. Not Electron: Tauri 2 gives one UI codebase for desktop and future iOS/Android, a small
  Rust shell and native capabilities behind an allowlist. Google OAuth runs in the system browser
  and returns through a deep link or loopback.
- **Consequences:** `apps/web` must work in the browser, in Tauri and at phone width. Modules use
  native features only through `platform`; Tauri commands and capabilities are added by the
  foundation owner. The desktop app talks to the server cross-origin (see D8).
- **Links:** `docs/PLAN.md` §1, §12; `docs/ARCHITECTURE.md` "Desktop / mobile"; commits `ff042a1`,
  `4a2a460`.

<a id="d3"></a>
## D3 (2026-11-26) Own Rust agent runtime Hive5 Core instead of herdr-core

- **Context:** agent runs must survive client disconnects and server restarts, run on the user's
  own device with their own Claude login and limits, and be isolated on the server.
- **Decision:** build **Hive5 Core** (`crates/hive-core`), a Rust daemon with durable agent and
  terminal sessions, JSON-RPC 2.0 over a per-user unix socket (named pipe on Windows), seq-numbered
  events with replay, and a runner mode for `/ws/runner`. It is an own implementation. The same
  binary is the desktop sidecar, the headless device runner and the server
  runtime.
- **Consequences:** `docs/HIVE5-CORE.md` is normative; the protocol changes together in the doc,
  `packages/hive-core-client/src/protocol.ts` and the OpenRPC schema. Server sessions run as a
  separate uid with a clean environment. The original "no herdr integration" stance is superseded
  for integration only by D12.
- **Links:** `docs/PLAN.md` §4b, §11; `docs/HIVE5-CORE.md`; commit `5052c79`.
- Superseded in part by D60 (the organization server is no longer an agent runtime; the binary stays the desktop sidecar and the device / VPS runner).

<a id="d4"></a>
## D4 (2026-11-26) Modular monolith: auto-registered modules, typed services, migration ranges

- **Context:** the first seven modules were built in parallel by separate agents and then
  integrated into one app.
- **Decision:** server modules are auto-registered (`modules/<name>/index.ts` → `register(ctx)`),
  web modules are discovered via `import.meta.glob`. Modules talk only through the typed service
  registry and bus events; shared types live in `packages/contracts`. Web modules import only
  `@/shell`, `@/ui`, `@hive/contracts` and themselves. Each module owns a migration number range;
  numbers are globally unique, applied files immutable.
- **Consequences:** startup validates migration names, ranges and duplicates
  (`apps/server/src/core/migrate.ts`). Cross-module UI uses slots instead of imports (PR #17 removed
  the one cross-module web import). Parallel PRs pick free migration numbers with gaps (117, 209,
  215).
- **Links:** `docs/ARCHITECTURE.md` (module table, Golden rules, Migrations, Services); commits
  `c0725fe`, `4a2a460`; PR #17.
- Extended by D86 (module manifest, optional modules switched per org).

<a id="d5"></a>
## D5 (2026-11-26) Agent safeguards: an agent never replaces a required human approval

- **Context:** v3 gave agents more reach: gates with rule cards, agents
  calling agents, automations.
- **Decision:**
  - An agent never fills a required human approval on a gate. An agent's approval counts as its
    owner's and does not satisfy an independent review of that owner's work.
  - Every run (agent, workflow, automation) records its cause (person, schedule, webhook, event,
    another agent). Runs from webhooks or third parties never run with the owner's authority.
  - Each agent has "who may call me" (owner / list / channel members / nobody) and owner commands
    `!stop`, `!reset`, `!off`.
- **Consequences:** the gate rule card includes "no agent approval instead of a human"; tool
  descriptions (`workflow_gate_decide`) and UI copy say an agent opinion is not an approval.
- **Links:** `docs/PLAN.md` §15.1 p.3, p.12; commit `c62eb3c`; PR #4.

<a id="d6"></a>
## D6 (2026-11-26) Borrowed projects: ideas vs code by licence

- **Context:** Hive5 learns from several open projects with different licences.
- **Decision:** from a source under a noncommercial licence: **ideas only, no code**. From
  Apache-2.0 sources (herdr / herdr-core among them): ideas; code only with the licence kept, NOTICE
  and attribution in the file. Not taken for v3: Nostr and crypto keys, own git hosting, community
  moderation, GPU mesh.
- **Consequences:** PRs that take an idea name the source. Extended by D20.
- **Links:** `docs/PLAN.md` intro and §15; `docs/HIVE5-CORE.md` intro; commit `3489077`.
- **Superseded by D93.**

<a id="d7"></a>
## D7 (2026-11-27) Workflow gates are decided only on their run page

- **Context:** the design review found that approving from lists bypassed gate rules and that a
  partial approval looked like an opened gate.
- **Decision:** a gate is decided **only on its run page**, through one shared `GateDecision`
  component. The "To approve" list, the dashboard, Inbox and chat show a summary plus
  "Open and decide" (`?gate=`). Feedback says what really happened ("Gate passed" vs
  "Your vote is recorded, still waiting for N people").
- **Consequences:** no approve buttons for gates anywhere else; workflow-gate messages in chat
  (PR #40) get a summary card only.
- **Links:** PR #4, PR #40.

<a id="d8"></a>
## D8 (2026-11-27) CORS allows every method the desktop app uses

- **Context:** the Tauri webview (`tauri://localhost`) is cross-origin; `@fastify/cors` defaults to
  `GET,HEAD,POST`, so every PUT/PATCH/DELETE from the desktop app failed as "No connection".
- **Decision:** server CORS allows `GET, HEAD, POST, PUT, PATCH, DELETE` explicitly. When `fetch`
  rejects but `/api/health` answers, the client reports a blocked request, not an outage.
- **Consequences:** a new HTTP method needs a CORS change and a preflight test
  (`apps/server/test/auth.test.ts`). Server-side fixes require updating the server the desktop
  app talks to.
- **Links:** PR #7.

<a id="d9"></a>
## D9 (2026-11-27) Shared agent, the caller pays; no silent fallback

- **Context:** PLQ-414 "team collaboration": who talks to which agent and whose Claude limit pays.
  Before, the payer rule was implicit and scheduled workflows could fall back to the org owner.
- **Decision:**
  - One agent = one identity, role and settings for the team; nobody gets a copy.
  - The payer is decided in one place, `resolveRunPayer` (`packages/contracts/src/payer.ts`): the
    human who wrote the triggering message (DM, @mention, thread reply, agent → agent chain); the
    person who started a task / manual / A2A run; the executor of an accepted handoff; for
    workflows the starter, or for event / schedule / webhook starts the **workflow author, never
    the org owner**; the automation owner for automation actions.
  - **No silent fallback.** The payer's last limit snapshot is checked before every run (server
    and device). An exhausted window, a missing account or a CLI limit error blocks the run; chat
    offers "Hand off…", workflow steps wait (`blocked`) instead of retrying on the same
    account.
  - An unattended workflow start whose author did not set up the trigger gets no owner authority.
  - Whose limit paid is visible ("on the limit of: <person>", run page, usage reports).
- **Consequences:** the payer depends only on the triggering message, not on the conversation
  structure (DM tabs, threads). Later features (router D18, batching PR #45, chains D19, guests
  D14) all key on the author.
- **Links:** PR #20 (PLQ-414), PR #26, PR #53; `docs/ARCHITECTURE.md` "Collaboration model";
  `docs/PLAN.md` §5a.

<a id="d10"></a>
## D10 (2026-11-27) Agent memory: new entries shared, old ones private to the owner

- **Context:** with a shared agent (D9), its memory must be useful to everyone without leaking
  what the owner stored before.
- **Decision:** agent memories written from PLQ-414 on are `team`; existing ones were migrated to
  `owner` (migration 703). Only the agent's owner can share an `owner` entry ("Share with
  team"). Non-owner runs read `team` memories plus the caller's personal memory; the owner's
  runs read all. The agent's `agent` knowledge scope stays owner-only. Webhooks, events and other
  people's automations get no agent memory. Admins cannot read, edit or delete owner-only entries.
- **Consequences:** `knowledge_memories.visibility`; `recall({ sharedOnly })`; owner-only WS events
  go only to the owner.
- **Links:** PR #20; `docs/ARCHITECTURE.md` "Agent memory".
- Amended by D66 (a memory about the agent written in a DM / group DM waits for the requester's confirmation before it is shared with the team; memories record their project and source run).
- Clarified by D152 (a new agent memory is `team` only when it comes from the agent's owner; from anyone else it is a suggestion).

<a id="d11"></a>
## D11 (2026-11-27) DM privacy: admins see usage and cost, never content

- **Context:** org admins could read every run, including other people's private DMs with agents.
- **Decision:** each person has their own 1:1 DM with an agent. The content of DM / group-DM runs
  (prompt, transcript, tool output, live stream, activity) is readable **only by the
  conversation's members**. Admins see usage and cost only (`GET /api/agents/runs/:id/usage`,
  per-run / per-person reports with `private: true` and no prompt). Channel and org-level runs stay
  readable for admins.
- **Consequences:** `access.ts` checks membership; `agent.run.finished` for DM runs goes only to the
  acting user and the executor. Every new view of run content (work block PR #39, approvals PR #40,
  search PR #41) applies the same filter. The README line "Agent security" that still says
  admins see private runs is outdated.
- **Links:** PR #20, PR #53 (cross-PR review).
- Superseded in part by D66 (admins see usage and cost of every run, never content; channel and org-level runs are no longer readable for admins; run content belongs to its participants).

<a id="d12"></a>
## D12 (2026-11-27) herdr integration, opt-in per device, both directions

- **Context:** PLQ-415: "can I start an agent in my app and see the open sessions in herdr, and the
  other way round?"
- **Decision:** an **opt-in** integration per device, two switches (Hive5 → herdr, herdr → Hive5),
  both **off by default**. Hive5 stays the source of truth for its runs, approvals and history;
  herdr is another window onto them. Imported herdr sessions are read-only, kept in server memory
  only and visible only to the device owner; sharing a device shares runs, not its terminals.
  Supersedes the "no integration with herdr" line of `docs/PLAN.md` §11 (D3 stays for the runtime).
- **Consequences:** migration 803; runner feature `local_sessions` gates every new message;
  `docs/HIVE5-CORE.md` §17. With both switches off nothing is discovered and no socket is opened.
- **Links:** PR #25 (PLQ-415).
- Superseded in part by D38 (imported sessions are no longer read-only).
- Superseded in part by D46 (the whole integration is an experimental feature, off by default).

<a id="d13"></a>
## D13 (2026-11-28) herdr core (`hc`, the Herdr app) is the primary herdr target

- **Context:** PR #25 targeted the herdr TUI; the owner runs the Herdr desktop app, whose daemon is
  herdr core (`hc`) with a different socket, JSON-RPC 2.0 protocol and OSC 7501 state reports.
- **Decision:** discovery prefers herdr core and keeps the TUI as a fallback. Integration is tested
  against a real `hc` on an isolated scratch session, never the user's own.
- **Consequences:** `docs/HIVE5-CORE.md` §17.7; diagnostics in Settings → Devices say what was
  found or searched; test daemons never see a developer's real herdr.
- **Links:** PR #31.

<a id="d14"></a>
## D14 (2026-11-27) A mentioned agent answers a DM as a guest; DM membership is identity

- **Context:** mentioning another agent in a private conversation made it join the DM, turning the
  1:1 into a 3-way conversation and making a real 1:1 impossible to reopen.
- **Decision:** a DM is identified by its member set (`dm_key`). A mentioned non-member agent (also
  in group DMs and in DMs between people) answers **that one message as a guest**; members, kind
  and key stay the same. A lasting 3-way talk is an explicit "Create a group conversation with @Agent".
  Channels keep "join on mention".
- **Consequences:** `ChatService.addMembers` refuses DMs and group DMs; guest replies carry
  `metadata.guest` and `invitedBy`; the guest's run is paid by the sender (D9) and is a private DM
  run (D11). Migration 107 repaired existing DMs without deleting anything.
- **Links:** PR #27.

<a id="d15"></a>
## D15 (2026-11-28) Design: state in a chip, amber only for "waiting on a person", three control heights

- **Context:** tinted cards and amber used for many meanings made the UI noisy; control sizes
  drifted.
- **Decision:** cards, rows, tiles and panels are neutral surfaces; a state is a chip with an icon
  and a word (`<Badge tone>`). **Amber means only "something waits for a person"**
  (`tone="waiting"`); other cautions use the neutral `warning` chip. Honey (`accent`) is the brand.
  Every control is 32 / 40 / 48 px (`h-control-sm|md|lg`); on touch nothing tappable is under
  40 px. Only the avatar in focus animates; sounds never play for what is on screen; what needs me
  elsewhere goes to the Notice Island.
- **Consequences:** `docs/DESIGN.md` is the rulebook; new cards (learning, limit pause, chain brake)
  follow it.
- **Links:** PR #42, PR #44, PR #48, PR #51, PR #52; `docs/DESIGN.md`.

<a id="d16"></a>
## D16 (2026-11-28) Lessons: owner → shared, anyone else → suggestion

- **Context:** rejected approvals (PR #40), 👎 feedback and rejected instruction proposals (PR #44)
  all teach the agent. One person's preference must not silently change a shared agent.
- **Decision:** one mechanism, `agents/lessons.ts` `saveLesson`, stored in the agent's memory with
  tag `lekcja` plus a source tag. From the agent's **owner** → `team` memory, used at once. From
  **anyone else, admins included** → an owner-only memory tagged `sugestia` that **no run uses**
  until the owner accepts it (or drops it); the owner is notified. Supersedes the PR #40 rule that
  stored a non-owner's lesson in their own memory.
- **Consequences:** the approvals API returns `lesson: 'shared' | 'suggested'`; withdrawing a 👎
  removes its lesson unless already accepted. An agent's proposal to change its own instructions
  changes nothing until the owner or an admin accepts it.
- **Links:** PR #40, PR #44; `apps/server/src/modules/agents/README.md`.

<a id="d17"></a>
## D17 (2026-11-28) Tool approvals in chat: who decides, what others see, hold-to-confirm

- **Context:** approvals asked by agents started from chat lived far from the conversation.
- **Decision:** the approval card appears under the agent's reply. Only the acting user and admins
  can decide; everyone else in the channel sees the card and its status, but not `input` / `detail`
  (the run may have used the acting user's private memory). High-risk approvals need press-and-hold
  (two-click confirm under reduced motion). Risk chips (`approval-risk.ts`) are a hint for the
  person deciding, **not a permission check**. Approvals don't expire on the server; they stay
  pending until decided or until the run ends.
- **Consequences:** one shared `ApprovalCard` across chat, run page, agent page, Dashboard and
  Inbox; the chat module reaches it only through the `chat.message.after` slot.
- **Links:** PR #40.

<a id="d18"></a>
## D18 (2026-11-28) Channel router without @mention is opt-in, off by default

- **Context:** idea F3: let agents answer channel messages that mention nobody.
- **Decision:** a per-channel setting "Agents may reply without an @mention", **off by default**,
  changeable only by channel owners and org admins. Candidates are picked by code (max 3, no
  signals → nobody); one cheap scoring call on the **message author's** account; no account or
  limit → skipped silently, never another account. Best candidate ≥ 0.6 answers and may pass with
  `[PASS]`. Cap: `maxPerHour` routed turns per channel (default 6, max 30). Every decision is
  logged and visible to channel managers.
- **Consequences:** migration 117; routed replies show why they answered; the chain brake (D19)
  applies to routed turns.
- **Links:** PR #46.
- **Superseded by D79.**

<a id="d19"></a>
## D19 (2026-11-28) Limit pause at 95 % and the agent chain brake

- **Context:** long runs could burn the payer's whole window, and agent ↔ agent chains could run
  away.
- **Decision:**
  - At **95 %** of the payer's 5-hour or weekly window a run is interrupted after the current tool
    result / turn and **parks** (`blocked`), with "Continue now", "Hand off…", "Resume after
    renewal" and "Cancel". Paused runs survive restarts.
  - An agent ↔ agent chain (the human message it started from + the payer) stops at the **autonomy
    brake**: default **6 runs or 15 %** of the payer's 5-hour window, org default plus per-channel
    overrides (admins). The payer or an admin decides "Continue (+N)" or "Stop the chain".
    Runs are reserved atomically. `MAX_AGENT_DEPTH` = 24 is the hard ceiling behind the brake.
- **Consequences:** migration 215; both cards use a neutral surface with the amber `waiting` chip
  (D15); both are decisions on Dashboard / Inbox and play the decision sound.
- **Partly superseded by D170** (who may continue).
- **Links:** PR #52.

<a id="d20"></a>
## D20 (2026-11-28) Copyleft source: ideas only; MIT source: code with attribution

- **Context:** a batch of features (F2–F12, U1–U9, W1–W6) came from an analysis of a project
  under the AGPL; the next round of architecture work (PLQ-417–426) comes from an analysis of a
  project under the MIT licence.
- **Decision:** from the **AGPL project**: ideas only: no code, CSS, tokens, icons, assets or copy;
  each such PR says the idea is an own implementation. From the **MIT project**: patterns freely;
  code may be reused **with attribution**, by adding the MIT notice and copyright to
  `THIRD_PARTY_NOTICES.md` and naming the source in the PR. Extends D6.
- **Consequences:** `THIRD_PARTY_NOTICES.md` is created with the first reused MIT code.
- **Links:** PR #40, PR #44, PR #45, PR #46, PR #52; the analysis is kept outside the repository.
- **Superseded by D93.**

<a id="d21"></a>
## D21 (2026-11-27) Post-merge verification PR after merges without CI

- **Context:** batches of parallel PRs (#5–#15, #16–#25, #36–#52) were merged without waiting for
  CI; combining them produced cross-PR bugs (a cross-module import, a handoff answer landing in the
  wrong DM tab, a chat run losing its first events).
- **Decision:** after such a batch, one **post-merge verification PR** runs the full checks on
  `main` (typecheck, build, web/packages, server ×2, migrations from scratch, `core:test`, desktop
  `cargo check`, a UI smoke), reviews cross-PR rules (payer, DM privacy, lessons) and fixes only the
  bugs caused by combining the merges. Pre-existing and environment-specific failures are named,
  not fixed there.
- **Consequences:** the known environment failures are listed in `AGENTS.md` §10.
- **Links:** PR #17, PR #26, PR #53.

<a id="d22"></a>
## D22 (2026-11-29) Agent governance: AGENTS.md, CLAUDE.md and this register

- **Context:** most changes are made by AI agents working in parallel; the rules were scattered
  across `docs/*.md`, module READMEs and PR descriptions, and decisions had no numbers.
- **Decision:** `AGENTS.md` is the short normative entry point; `CLAUDE.md` points to it;
  decisions are numbered `Dn (date)` here, append-only, with "supersedes" for changes. One Linear
  issue → one branch → one PR with `Fixes PLQ-xxx`; signed commits, never bypassed; agents never
  merge their own PRs.
- **Consequences:** a PR that implements an owner decision adds its entry here in the same PR.
- **Links:** PLQ-417 (this change).

<a id="d23"></a>
## D23 (2026-11-29) Desktop updates are served through the Hive5 server proxy

- **Context:** the updater endpoint was a hardcoded tailnet host; the GitHub repository
  (`mateuszpalak/hive5`) is private, so its `releases/latest/download/latest.json` is not
  reachable for the desktop app without credentials.
- **Decision:** the desktop app checks for updates at runtime at the Hive5 server the user
  configured: `<server>/api/desktop/updates/{{target}}/{{arch}}/{{current_version}}` (the server
  proxies the release's `latest.json`, `HIVE_DESKTOP_UPDATE_MANIFEST_URL`). No hostname is baked
  into the app. A build-time override (`HIVE_UPDATER_ENDPOINT` repository variable, https only)
  replaces it; GitHub Releases' `latest.json` is the option once the repository or its releases
  are public. Bundles are always verified with the updater public key.
- **Consequences:** updates require an https server URL; the updater plugin's JS `check()` is not
  used (no `updater:default` permission), the shell exposes `app_update_check` /
  `app_update_install`.
- **Links:** PLQ-426, PR #66.

<a id="d24"></a>
## D24 (2026-11-29) Closed error codes on the wire (HTTP API and Hive5 Core)

- **Context:** server errors carried free-form `code` strings, Hive5 Core used ad-hoc reason
  strings, and the web client matched HTTP statuses and messages loosely (PLQ-425).
- **Decision:** the HTTP API answers `{ error: { code, message, details? } }` where `code` is one of
  `API_ERROR_CODES` (`packages/contracts/src/api-errors.ts`); Hive5 Core's `error.data.reason` is one
  of Rust `ErrorReason` (mirrored as TS `CORE_ERROR_REASONS` and the OpenRPC `ErrorReason` schema).
  Codes and reasons are added, never renamed (the existing snake_case strings were kept, except
  `validation_error`, which became `validation_failed`). A client that receives a code it does not
  know treats it as `unknown` and still shows the server's message. The web client reacts to codes,
  not statuses, and keeps one Polish fallback text per code.
- **Consequences:** a new error code is a contract change (contracts + web message table, or
  Rust enum + TS list + schema); tests keep the TS and Rust lists equal.
- **Links:** PLQ-425.

<a id="d25"></a>
## D25 (2026-11-29) "Always allow…": permission rules from a tool approval

- **Context:** every ask-first tool call needed a click, even `npm test` for the hundredth time
  (PLQ-428). Autonomy levels (PLQ-430) and stop rules (PLQ-434) build on the same check.
- **Decision:**
  - A person creates a rule **only from a pending tool approval they may decide** (D17: the acting
    user or an admin), through the decide route; the server recomputes the proposals from that
    approval (exact binding); no route or tool lets an agent create, widen or approve a rule.
  - Rule shapes: exact Bash command; Bash command prefix (argv tokens, never a bare `*`; no prefix
    for interpreters, wrappers, `sudo`, network and destructive programs, or install / publish /
    push / config subcommands); Edit or Write of a file / `dir/**` inside the run's workspace
    (never secrets, `.git`, `.claude`, `.github`); one MCP tool; one web domain or its subdomains
    (never a public suffix). The card proposes the narrowest first and at most one notch wider.
  - A prefix rule never matches a command with `;`, `&`, `|`, `$(…)`, backticks, `$VAR`,
    redirects, subshells, comments or newlines; only an exact-command rule covers those.
  - Scope: this agent in this project (default) or every agent of the project. A rule applies to
    the runs of the approval's acting user; only an admin may make it apply to everyone. Rules
    apply only to runs the person started themselves (`autoApproveTools`): webhooks, events,
    untrusted agent chains and other people's automations keep asking.
  - **High-risk calls always ask** (the risk level `high`, privilege escalation, network + secrets,
    files outside the workspace or with secrets, local / IP URLs): no proposal, and an existing
    rule never matches them. `request_approval` is never rule material.
  - Every auto-allowed call is an `agent_approvals` row decided by the rule (`rule_id`, no
    `decided_by`) and an `approval_auto` run event shown as "Allowed by rule …". Rules are listed
    and revocable on the agent page and in Settings › Approval rules (creator, the person concerned,
    the agent's owner or an admin revoke); creation and revocation are audited.
- **Consequences:** migration 219; `decideToolPermission` (contracts) is the single decision point
  (PLQ-430 adds a level, PLQ-434 adds `stops`, and a stop always wins). D17 still holds: the risk
  chips stay a hint for the person; the stops are the permission check.
- **Links:** PLQ-428; `packages/contracts/src/permission-rules.ts`, `apps/server/src/modules/agents/permission-rules.ts`.

<a id="d26"></a>
## D26 (2026-11-29) Hive5 Core frames are validated against a Rust-generated schema

- **Context:** the TS client trusted every NDJSON frame of the daemon (`JSON.parse(...) as …`), and
  neither side said which contract it spoke beyond the protocol number (PLQ-424).
- **Decision:** the Rust frame types are the source of truth: they derive `schemars::JsonSchema` and
  generate the committed `crates/hive-core/schema/hive-core.schema.json` (a test fails when it is
  stale). The TS client keeps hand-written zod schemas, tested against that file and against sample
  frames built from the Rust types, and validates every incoming frame: malformed → logged and
  dropped, never thrown into callers; unknown notifications / event types → ignored. `server.hello`
  carries `contractRevision` + `capabilities` with the same rules as the server contract (PLQ-421):
  bump the revision only for incompatible changes, add capabilities for additive ones. The client
  accepts every revision from `CORE_MIN_CONTRACT_REVISION` (0, i.e. daemons built before this change)
  up to its own; outside that range it refuses with "Hive5 Core needs an update" / "The Hive5
  app needs an update". hive-core reads the server's revision from the runner hello and only
  logs a mismatch.
- **Consequences:** a frame change regenerates the schema and the samples and updates `schema.ts`;
  raising `CORE_MIN_CONTRACT_REVISION` is how the client starts requiring a newer daemon.
- **Links:** PLQ-424, D24, PLQ-421.

<a id="d27"></a>
## D27 (2026-11-29) Typed Tauri commands; no generic daemon passthrough from the webview

- **Context:** the desktop shell exposed `core_call(method, params)` (any allow-listed hive-core
  method with untyped JSON) and ad-hoc commands returning `String` errors, with hand-written TS
  types in `apps/web/src/platform/*` that could drift from Rust (PLQ-423).
- **Decision:** every Tauri command is typed with `tauri-specta` (+ `specta`, pinned exactly while
  they are release candidates). One command per intent; each hive-core method the UI uses has its
  own command, and the daemon connection sends only `core::Method` variants. All commands return
  the tagged `CommandError` (`kind` + Polish `message`; daemon errors keep `code` and `reason`).
  The TS bindings (`apps/web/src/platform/bindings.ts`) are generated and committed; a cargo test
  fails when they are stale. Web code reaches them only through `platform`.
- **Consequences:** a new native capability or daemon method for the UI is a new Rust command
  (and `Method` variant), never a wider passthrough; changing a command means running
  `npm run desktop:bindings`. The desktop crate mirrors the subset of hive-core reply shapes the
  UI reads (`src/ipc.rs`); hive-core and its OpenRPC schema stay the protocol's source of truth.
- **Links:** PLQ-423.

<a id="d28"></a>
## D28 (2026-11-29) Agent results are reviewed by version; commit only after acceptance

- **Context:** agents change code in task worktrees (`hive/task-<n>`), but nobody had to look at
  the change before it went further; workflow gates approve a stage, not a set of changes.
- **Decision:** every finished turn that changed a task worktree adds an immutable version
  (v1, v2, …) to the worktree's open review: a snapshot commit on a hidden ref
  (`refs/hive/results/<review>/v<n>`), diffed against the worktree as it was before the first
  versioned turn. Decisions name the version and apply only to the latest one. "Accept this
  version" is a human decision: agents have no tool for it and personal API tokens (scripts, MCP,
  agents) are refused. "Revise" sends the person's feedback to the same agent session as the
  next turn (same task, conversation and runner) and runs on the limit of the person who asks
  (D9). "Create commit and PR": commit of the accepted tree to the task branch, pushed when the
  repository has a remote. It is available only when the latest version is accepted and the files
  have not changed since. Anyone who may read every run of the review may decide (DM reviews:
  only the conversation's members, D11).
- **Consequences:** device runs (repository on the person's machine) have no versions yet; an
  agent can still `git push` from its worktree with the usual tool approval (a later issue may
  gate that on acceptance too); line comments on the diff come with PLQ-431.
- **Links:** PLQ-429.

<a id="d29"></a>
## D29 (2026-11-29) Codex is the second agent provider, driven by `codex app-server`

- **Status:** accepted by the owner (2026-11-29).
- **Context:** PLQ-427 asks for Codex and Claude agents side by side in the same channel. Codex
  CLI ships `codex app-server` (JSON-RPC over stdio, the protocol of the Codex IDE extensions)
  with threads, turns, streamed items, command / file-change / MCP approvals, token usage and
  plan rate limits.
- **Decision:** Codex runs through `codex app-server`, never through a terminal UI. hive-core
  spawns it per session (`agent.provider = "codex"`, feature `codex`, docs/HIVE5-CORE.md §6.7) on
  the server and on devices; the provider plugin `plugins/codex` runs the same protocol in
  process when the daemon does not announce `codex`, and serves login (ChatGPT device code; the
  user signs in, Hive5 never does it for them), account status and limits. Codex events map onto
  the existing run event model with Claude's tool names, so approvals (risk chips), the work block
  and usage need no Codex special case. Permission modes map to Codex policies that are never
  wider (`ask_first` = workspace writes only, no network, ask for anything Codex does not consider
  safe); every Codex approval request becomes a Hive5 approval card and is answered `accept` /
  `decline` only (never "for the session"). Each Hive5 user has their own `CODEX_HOME` on the
  server (login stored there, not in a shared keyring); devices use the user's own `~/.codex`.
  Unknown limit windows are shown as "unknown", never as 0 %. The plugin is `experimental`.
- **Consequences:** the payer check and the 95 % limit pause work on Codex's windows; the chain
  brake's 15 % rule still reads the payer's Claude window only (follow-up); Codex sessions have no
  guard hooks; the server image needs the `codex`
  CLI for Codex agents on the server (`HIVE_CODEX_BIN` / `HIVE_CORE_CODEX_PATH`).
- **Links:** PLQ-427. Own implementation.

<a id="d30"></a>
## D30 (2026-11-29) Decision requests and scoped decision tokens

- **Context:** agents and scripts (CI) need to ask a person a structured question and wait for
  the answer (PLQ-432). Personal API tokens are full sessions; giving one to CI would hand it
  everything the person can do. Choice cards addressed to a person in a channel without a mention
  reached the Notice Island silently.
- **Decision:** one mechanism, `chat_decisions` + a choice card (`metadata.choices.decision`),
  used by the hive tool `request_decision` (blocks the tool call; default 30 min, max 24 h →
  `timed_out`) and by `hive ask` / `POST /api/chat/decisions`. The first answer wins (conditional
  update), later answers get 409 with who answered; the answer posts no reply and starts no agent
  turn. Scripts authenticate only with **decision tokens** (`hive_dec_…`, scope `decisions:ask`,
  optionally bound to one channel, stored as HMAC, shown once, created / revoked in Settings →
  API tokens): they never work as a session and read only their owner's decisions. Without
  `to`, anyone who may write in the conversation answers (in a 1:1 DM: its person); an agent asks
  someone other than the person it works for only in a channel. An open card / decision addressed
  to a person always notifies them as an `approval` (the waiting sound, Notice Island, Inbox),
  whatever the channel's notification level. A person's decision never replaces a required
  approval (D5).
- **Consequences:** `/mcp/run` answers calls of tools that wait for a person (`request_decision`,
  `request_approval`) as SSE with keepalive comments. `POST /messages/:id/choice` returns
  `reply: null` for decision cards.
- **Links:** PLQ-432.

<a id="d31"></a>
## D31 (2026-11-29) Restarts wait for "Continue"; Claude Code CLI conversations are imported read-only

### Part 1: a run a restart interrupted waits for "Continue" (no automatic resume)

- **Context:** a hive-server restart failed the runs it interrupted, while a Hive5 Core or device
  restart resumed them by itself with a recovery prompt: work (and the payer's limit) went on
  without anybody deciding, or was lost. The owner decided in PLQ-436 that "Continue" replaces
  the automatic resume.
- **Decision:** runs interrupted by any restart (hive-server: in-process runs that were `running` /
  `blocked`; Hive5 Core and device runners: a turn that ended `interrupted`) **park** in `blocked`
  with a pause of reason `restart` ("Interrupted by a restart"), the same mechanism as the 95 %
  pause (D19). The person behind the run (or the payer / an admin, as for D19) picks "Continue"
  (the provider session is resumed with a continuation prompt; the limit guard keeps watching) or
  "Cancel". Hive5 no longer sends a recovery prompt to Hive5 Core or devices. Queued runs and
  workflow steps (which have their own retry) fail as before.
- **Consequences:** migration 218 (`agent_run_pauses.reason`); `run.done {reason: 'restart'}` in
  the runner protocol; runners released before PLQ-436 still resume by themselves with their own
  default prompt.
- **Links:** PLQ-436.

### Part 2: Claude Code CLI conversations: read-only import into a DM tab, continued on the same device

- **Context:** people start work in Claude Code CLI and want to continue it with a Hive5 agent.
- **Decision:** the device (Hive5 Core) lists and reads `~/.claude/projects/**/<session>.jsonl`
  **read-only** and only when its owner asks (the list while the import page is open, one
  transcript when they import it); a device shared with someone does not share its owner's
  history. An import creates a **new tab in the importer's DM with the chosen agent** holding a
  bounded copy of the user / assistant text; the tab is **read-only** until the importer clicks
  "Continue in Hive5". From then on the agent continues the same Claude session (`--resume`) on
  that device, in the folder the conversation was started in (read by the device, never sent by
  the server), on the importer's account (caller pays, D9). DM privacy applies (D11).
- **Consequences:** runner feature `claude_sessions`, local RPC `claude.sessions` / `claude.read`,
  `RunnerJob.cwdSource`, migration 121 (`chat_conversations.import_meta`), `docs/HIVE5-CORE.md` §18.
- **Links:** PLQ-436.

<a id="d32"></a>
## D32 (2026-11-29) Autonomy levels Ask / Auto / Full with scoped overrides; stops always win

- **Context:** after "Always allow…" (D25) people still clicked through every low-risk call
  of a new kind; the owner wanted one autonomy setting with overrides and a visible log of what
  Hive5 decided on their behalf (PLQ-430).
- **Decision:**
  - Three levels for tool approvals: **Ask** (default: every call without a rule asks), **Auto**
    (low-risk calls inside the run's workspace are allowed; deleting, moving, history rewrites,
    hidden code, network, paths outside the workspace, medium and high risk ask), **Full**
    (everything is allowed except the stops). The stops (high risk, privilege escalation, network
    + secrets, files outside the workspace or with secrets, local / IP URLs, `request_approval`,
    and the stop rules of PLQ-434) are never passed by any level.
  - Overrides cascade org → project → agent → channel → automation → run; the narrowest scope
    with a value wins; at one scope a person's own value beats the admin's value for everyone.
    **No org-wide Full.**
  - Authority follows who may decide the approvals (D17): everyone sets their own value (it only
    covers their own runs); only admins set a value for everyone, the org default and an
    automation's level; a run's level is set by its acting person or an admin. Agents cannot
    change a level.
  - Same scope limit as D25: levels apply only to runs the person started themselves. Webhook,
    event, untrusted agent-chain and other people's automation runs stay on Ask unless an admin
    set a level for that automation.
  - Every call a level allowed is recorded like a rule decision (an approved `agent_approvals` row
    without `decided_by`, with the level and where it came from) and shown in the run as
    "Decided automatically: autonomy level Auto", in "What Hive5 decided for you" and
    in the counter "Hive5 decided for you N times today" (today in the person's time zone).
  - Full is switched on with press-and-hold and shown as a `warning` chip while it applies (amber
    stays reserved for "waiting for a person", D15).
- **Consequences:** migration 231; `decideToolPermission` takes `autonomy`; the agent permission
  mode "Full permissions" stays a separate setting (PLQ-434 enforces the stops for it).
- **Links:** PLQ-430; `packages/contracts/src/autonomy.ts`, `apps/server/src/modules/agents/autonomy.ts`.

<a id="d33"></a>
## D33 (2026-11-29) Stop rules: dangerous commands always wait for a person

- **Context:** "Always allow" rules (D25) and the agent's "full access" mode let calls run
  without asking; before `git push --force`, `git reset --hard`, `rm -rf` or a production
  migration a person must always be asked, whatever else allows it (PLQ-434). Autonomy levels
  (PLQ-430) need the same guarantee.
- **Decision:**
  - A registry of built-in stop rules (`STOP_RULES`, `packages/contracts/src/stop-rules.ts`) is
    part of every permission decision; built-ins **can't be switched off or downgraded** by
    anyone. Admins add their own patterns for the organisation or one project (program + words
    in order); members see all rules in Settings › Stop rules.
  - Detection works on the commands a shell would really run (wrappers, `sudo`, env prefixes,
    `bash -c`, `eval`, chains, pipelines, substitutions, aliases set in the call). One matching
    command stops the whole call; input too complex to read stops too. When in doubt, stop.
  - A stop always wins: no "Always allow" rule matches it and none is proposed; "full
    access" and future autonomy levels never allow it. The approval stores the rule and the card
    shows "Stop rule: …" with press-and-hold.
  - "Full access" is enforced by the server: executors (Agent SDK, Hive5 Core, protocol v2
    devices) run such agents as `ask_first` and the server allows every call that hits no stop
    rule without recording an approval. If the check fails, a person is asked. Codex keeps its
    `full` sandbox (network on) but asks in it (approval `untrusted`), reaching the same check.
- **Consequences:** migration 227 (`agent_stop_rules`, `agent_approvals.stop_rule`); protocol v1
  devices keep deciding locally; scripts run from files and the user's own git aliases are not
  inspected. PLQ-430 passes `permissionStopsWith(custom)` to `decideToolPermission` and must not
  turn a `stop` into `allow`.
- **Links:** PLQ-434; `packages/contracts/src/stop-rules.ts`, `apps/server/src/modules/agents/stop-rules.ts`.

<a id="d34"></a>
## D34 (2026-11-29) Line comments reach the agent through the composer

- **Context:** D28 left line comments on the result diff for PLQ-431; the owner asked that "Send
  to agent" puts the comment into the composer as a token, from which the person sends it (with
  their own words) to the agent.
- **Decision:** a line comment (file + line range + side, on a result version or on the live
  worktree changes) is a draft that only its author sees until it is sent; "Send to agent" turns
  it into a token (chip) of the composer that continues the work with that agent. On a review the
  composer is "Revise": one next turn with the text and every token, same session, on the sender's
  limit, acceptance withdrawn (D28, D9). On the live worktree panel the composer steers the run in
  progress when the run takes steers (its acting user only), else sends the next turn the same way.
  For a run that answered a chat message the tokens go to the chat composer of that conversation.
  The quoted code comes from the server's diff, never from the client. Sent comments stay on the
  version they were written on and are marked outdated when their lines changed later. Reading
  follows D28 / D11; personal API tokens cannot write or send comments.
- **Consequences:** a turn-based (SDK) run takes no comments while it works; they wait as tokens;
  comments on a device run's repository are not possible (the server cannot read it).
- **Links:** PLQ-431.

<a id="d35"></a>
## D35 (2026-11-29) "Plan first": read-only until a person approves the plan

- **Context:** for bigger changes a person wants to see what the agent intends before it touches
  anything (PLQ-433). Claude has its own plan mode (`ExitPlanMode`); other providers (Codex,
  PLQ-427) do not, and Hive5 runs agents on three runtimes (Agent SDK, Hive5 Core, devices).
- **Decision:**
  - A run plans first when the run asks for it (`context.planFirst`, "Plan first" on the
    manual run), when its conversation's default is on (`agent_plan_first_channels`, the header
    toggle; anyone who may write there sets it) or when the agent's default is on
    (`agents.plan_first`). Only `true` counts: a run cannot switch a default off.
  - While planning the run is **read-only on every runtime**: the runtime gets `read_only`
    (Claude via the Agent SDK additionally runs in its own `permissionMode: 'plan'`), and every
    non-read-only Hive5 / app tool refuses in its handler. In the single decision path
    (`decideToolPermission`, D25 / D32 / D33) planning sits right after the stops: **stops →
    planning → "Always allow" rules → autonomy level**. A call hitting a stop rule still waits
    for a person (D33); any other call that reaches the approval path is refused: no rule, no
    autonomy level, no "full access" and no click lets it through before the plan is approved.
  - The agent hands the plan over with Claude's `ExitPlanMode` (intercepted, never executed) or
    the Hive5 tool `submit_plan`. The plan is agent output: bounded (40 000 chars), stored as a
    version (`agent_run_plans`), never instructions. The run then parks (`blocked`, provider
    session kept) and the plan card waits for a person: amber `waiting` chip, Notice Island with
    the decision sound, card under the reply / on the run page.
  - "Approve plan" continues **the same run and provider session** with the agent's normal
    permissions (its autonomy level and "Always allow" rules, D25); "Revise plan" sends the
    feedback to the same session, still read-only, and the next version replaces the card;
    "Reject" ends the run. Decisions name the version and apply only to the latest one.
  - Only the person behind the run or an admin who may read the run decides, in an app session:
    personal API tokens (scripts, MCP, agents) are refused; an agent never approves its own plan
    (D5). Who, when and which version is stored on the plan and audited (`agent.plan.*`).
  - A provider declares the capability in its manifest (`provider.planMode`, Claude ≥ 1.5.0).
    Without it the option is disabled with the reason, saving an agent with it is refused and a
    run that would plan first (also from a conversation default) is refused with
    `plan_first_unsupported` instead of working unplanned.
- **Consequences:** migration 235; Claude provider plugin 1.5.0; a parked run survives a server
  restart like a limit pause (D19). Dashboard / Inbox do not list plan cards yet (follow-up).
- **Links:** PLQ-433; `packages/contracts/src/plan-first.ts`, `apps/server/src/modules/agents/plans.ts`.

<a id="d36"></a>
## D36 (2026-11-29) Project model: project = product, boards = streams of work, 0..N repositories

- **Context:** today a project is exactly one repository and one task board. The owner also runs
  a large microservices product with several teams, each with its own board, and many
  repositories in one project. `docs/proposals/project-model.md` compared three variants; on
  2026-11-29 the owner accepted all of its recommendations ("I accept the recommendations"): variant A,
  sections 4–9.
- **Decision:**
  - **Project = product** (the unit of rules, knowledge and stop rules, as today). A **board** is
    a stream of work, usually one team, ≥ 1 per project. A board does not have to be a team (e.g.
    "Bugs", "Release"); the team is an optional board attribute. A **repository** is where an
    agent works, 0..N per project, with a role and a description.
  - **The team is a label** (filters, notifications, default assignment). It does not restrict
    visibility in v1: every member of the organization sees every board.
  - **Task numbering stays per project** (`PLAT-42`) and a task keeps its key when it moves
    between boards.
  - **Work across several repositories = sub-tasks**, one repository each (own worktree, own PR,
    own review, D28). A single task spanning several repositories is v2, only on request.
  - **Repository routing: an agent never guesses the repository.** Resolution order: the run's
    repository (`context.repoId`) → the task's repository (`tasks.repo_id`) → the board's default
    repository → the project's only repository. When it is still ambiguous, the UI requires a
    choice before start ("Assign task" shows the field when there is more than one candidate);
    for starts without a UI (webhooks, automations, channels, agent ↔ agent) the agent asks with
    `request_decision` (D30) and creates the worktree only after a person chose. The agent gets a
    map of the project's repositories in its prompt: data, not authority.
  - **The top bar selects only the project.** The board is chosen on the Tasks screen (with
    "All boards") and remembered per person and project; the other screens do not split by
    board.
  - **Linear:** a Linear team = a Hive5 board, a Linear project = a Hive5 project. A mapping
    setting lets one Linear team serve several Hive5 projects; then the Linear project or a label
    decides which one.
  - **Scopes:** the only per-repository scope in v1 is file-based "Always allow" rules (D25)
    carrying `repo_id`, so `src/**` approved in one repository does not apply in another.
    Autonomy levels (D32) and stop rules (D33) stay per project; "payments always asks" is a
    per-path custom stop rule.
  - **The code index is opt-in per repository**, on by default for the project's main
    repository.
  - **A team channel may have a default board** for tasks created from its messages.
- **Consequences:** migration: every existing project gets one board "Main" and 0..1 repository
  from its current settings (`repoPath` / `repoUrl` / `githubRepo`); existing task keys, columns
  and settings stay, and nothing changes for the user until a second board or repository is
  added. `projects.settings` repository fields stay readable for backward compatibility. The
  Hive5 Core path mapping moves from project to repository, a protocol change in all three places
  at once (`AGENTS.md` §3) with a new capability and a fallback from the old project key.
  `UserSettings.dashboard.projectId` goes away.
- **Links:** PLQ-449; proposal `docs/proposals/project-model.md` (PR #86). Implementation:
  PLQ-451 project repositories, PLQ-452 boards in Tasks, PLQ-453 repo in the task and repo choice
  by the agent, PLQ-454 code index per repo, PLQ-455 Hive5 Core path per repo, PLQ-456 Linear
  team→board, PLQ-457 webhooks and CI checks per repo, PLQ-458 file rules per repo, PLQ-459
  a channel's default board, PLQ-460 context cleanup.
- **The channel default board part is superseded by D79.**

<a id="d37"></a>
## D37 (2026-11-29) Hive5 Core is `hive5-core` everywhere, no backward compatibility

- **Context:** after the rename to Hive5 (D1) the daemon was still called `hive-core` everywhere:
  the binary, the crate, the TS client package, env vars, paths, protocol strings and docs.
- **Decision:** everything is renamed to `hive5-core`: the binary and the crate
  (`crates/hive5-core`, lib `hive5_core`), `@hive/hive5-core-client`, `HIVE5_CORE_*` env vars,
  state / socket / pipe names, the systemd unit `hive5-core.service`, protocol and client strings
  (`hive5-core-cli`, MCP server `hive5_core`, `CLAUDE_CODE_ENTRYPOINT=hive5-core`), log lines and
  `docs/HIVE5-CORE.md`. The owner is the only user, so there is **no** backward compatibility: no
  `hive-core` alias, no fallback to `HIVE_CORE_*`, no state migration code.
- **Consequences:** an existing install is moved by hand once (rename `HIVE_CORE_*` in `.env`,
  move the state dir, swap the systemd unit, rebuild the desktop app). Applied migrations and
  released plugin / catalog versions keep the old name in their text; the next plugin release
  updates its comments. Decisions above keep their original wording.
- **Links:** PR #106.
- Superseded in part by D90 (the pre-release reset to 0.1.0 replaced the released plugin / catalog versions).

<a id="d38"></a>
## D38 (2026-11-29) herdr sessions are interactive in Hive5: live view and the owner's typing

- **Context:** PLQ-470. Imported herdr sessions were a text preview refreshed every 5 s plus the
  `herdr agent attach` hint (D12: "read-only"), so the owner could not answer an agent's question or
  its own permission prompt from Hive5. herdr core (the Herdr app) streams a terminal and takes keys
  on a framed `terminal.attach`; the herdr TUI takes raw input (`pane.send_text`) and can be read.
- **Decision:** supersedes the read-only part of D12 (the rest, opt-in per device, owner only,
  memory only, stays).
  - Opening an imported session shows it **live** in Hive5's terminal view (herdr core: its byte
    stream; herdr TUI: the visible screen polled every 250 ms).
  - The view starts as **"View only"**; **"Take over control"** sends what the person types
    (and quick keys: Enter, Esc, Ctrl-C, arrows, Tab) to the pane. Only the device owner, only with
    "Show sessions from herdr" on, only sessions the device reported, only from the owner's
    authenticated session.
  - **Hive5 never types or approves on its own (D5):** every byte comes from a person's keyboard;
    nothing herdr sends is executed or interpreted. Input is size- and rate-limited; take-over
    sessions are audited with counts, never the typed text.
  - herdr state is shown as a chip; `blocked` is amber (waiting on a person, D15) and gets a Notice
    Island entry "herdr: <agent> is waiting" that opens the live view.
  - New runner feature `local_sessions_live`, server capability `herdr-live` and hive5-core
    capability `herdr-live`; older servers / runners keep the preview.
- **Consequences:** `docs/HIVE5-CORE.md` §17.8; `herdr.attach|input|resize|detach` (RPC),
  `local.attach|input|resize|detach` (runner), `/api/runners/local-sessions/:id/live…` (REST),
  `runner.local_live.*` events. The herdr TUI keeps its layout size. Sizes on herdr core (owner,
  2026-11-29):
  - **Desktop:** taking control sizes the terminal to the Hive5 view (hc's active-viewer rule);
    releasing control, closing the view, a missed keep-alive (lease) or the device going away
    gives the terminal back the size it had before the take-over.
  - **Phone** (coarse pointer or narrower than `md`): the pane is never resized by default
    (`keepSize`); the view scales so the full herdr width fits the screen, without horizontal
    scroll, in view-only and control mode. "Fit terminal to screen" (off by default,
    remembered on the device) opts into resizing like the desktop.
  - The view still opens as "View only".
- **Links:** PLQ-470.

<a id="d39"></a>
## D39 (2026-11-29) Hive5 is licensed under Apache-2.0

- **Context:** PLQ-476, preparing the repository to go public. The repo had no `LICENSE`; the
  crates said `UNLICENSED`. Options were MIT, Apache-2.0 or AGPL-3.0 for the server.
- **Decision:** the whole repository (server, web, desktop, Hive5 Core, packages) is
  **Apache-2.0**. `LICENSE` holds the full licence text, `NOTICE` the copyright line and the
  attributions; every `package.json` and `Cargo.toml` says `Apache-2.0`. Contributions are accepted
  under the same licence (section 5 of the licence, no separate CLA). Marketplace content and code
  plugins keep the licence stated in their own `manifest.json`.
- **Consequences:** copied Apache-2.0 code (e.g. from herdr) keeps its header and is listed
  in `NOTICE` (D6). `deny.toml` also checks our own crates. New dependencies must be compatible with
  Apache-2.0 distribution: permissive licences and MPL-2.0 as allowed by `deny.toml`; anything else
  is reviewed first. Community files: `CONTRIBUTING.md`, `SECURITY.md` (private vulnerability
  reporting on GitHub), `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1), issue and PR templates.
- **Links:** PLQ-476.
- Superseded by D93 in part: `NOTICE` lists included code and required attributions, not sources of ideas.

<a id="d40"></a>
## D40 (2026-11-29) The chain brake's 15 % rule counts the window of the agent's provider

- **Context:** D19's chain brake read only the payer's Claude 5-hour window, while the 95 % pause
  and the payer check already used Codex's windows (D29, "follow-up"). A chain of Codex agents
  could run without the percent rule ever applying.
- **Decision:** the percent rule counts the payer's 5-hour window of the provider of the agent
  that runs the turn (Claude or Codex). Each provider is measured from its own baseline: the
  payer's reading when the chain first starts one of that provider's agents. The chain brakes when
  any provider of the waiting agents used its allowance; "Continue (+N)" grants the same share of
  every provider's window again. A provider without a reading has an unknown share ("unknown"),
  never 0 %. The run count rule is unchanged (one count per chain and payer). Extends D19 and D29.
- **Consequences:** migration 238 (`agent_chains.start_windows` / `extra_percents` per provider,
  `agent_chain_brakes.provider`; existing Claude baselines move under `claude`); `ChainBrake`
  carries `provider` and the card names the window ("5-hour Codex window").
- **Links:** PLQ-440.

<a id="d41"></a>
## D41 (2026-11-30) Org invites from Settings; removed members stay out

- **Context:** PLQ-477. Access to a server was only the `.env` allowlist (`HIVE_ALLOWED_EMAILS` /
  `HIVE_ALLOWED_DOMAINS`); every new person joined the oldest org as a member, and adding someone
  meant editing `.env` and restarting. Members could not be removed, only change role.
- **Decision:**
  - Owners and admins invite an e-mail with the role member or admin (never owner: ownership is
    handed over by changing a role). An invite is valid 14 days; resending renews it,
    cancelling revokes it. One pending invite per org and e-mail.
  - An e-mail with a valid invite signs in with Google without an allowlist entry and joins the
    inviting org with the invited role (not the oldest org). After that a membership that came
    from an accepted invite admits it; a membership that came only from the allowlist does not,
    so taking an address off the allowlist still locks that person out.
    Expired and revoked invites admit nobody.
  - The invite is a text to copy (steps, server address, `hive5://join?server=…` deep link). No
    e-mail is sent: the server has no SMTP; sending is a follow-up.
  - Admins remove members and admins; only an owner removes an owner, never the last one; nobody
    removes themselves. A removed person is remembered and the allowlist does not add them back;
    only a new invite does. Without another org their sessions and API tokens are revoked.
  - The allowlist stays as the server administrator's option.
- **Consequences:** core migration `026_core_org_invites.sql` (`org_invites`,
  `org_member_removals`); server capability `org-invites`; events `org.member.removed`,
  `org.invites.changed`, and `org.member.added` is now emitted when someone joins at login.
  Invited addresses of a Google OAuth client in *Testing* mode must also be Google test users
  (shown in the invite dialog and in `docs/GUIDE.md`).
- **Links:** PLQ-477.

<a id="d42"></a>
## D42 (2026-11-30) The app speaks English and Polish; English is the base and default

- **Context:** PLQ-478 (with PLQ-474, the whole repository in English). The web app was Polish only,
  with copy hard-coded in components and dates formatted with `'pl-PL'`.
- **Decision:**
  - **English is the base and default UI language, Polish is a translation.** Every UI string has
    an English and a Polish entry; a person picks **English / Polski / System** (the browser / OS
    language) in Settings → Appearance. The choice is stored in their user settings on the server
    (`UserSettings.locale`: `'en' | 'pl' | 'system'`, absent = English) so every device follows it,
    and the app switches without a reload.
  - **No i18n dependency:** a small typed layer in `apps/web/src/lib/i18n` (`defineMessages`,
    `Intl.PluralRules` for Polish plural forms, `Intl` date / number helpers). TypeScript checks
    that Polish has every English key and the Polish plural forms; a test checks placeholders and
    that no catalog has an em dash.
  - **Catalogs live next to the code they serve**, one namespace per area: `messages.ts` /
    `*.messages.ts` in `app`, `ui`, `lib`, `platform` and in each web module; modules get the API
    from `@/shell`.
  - Web tests run in Polish (`apps/web/src/test-setup.ts`), so existing text assertions keep
    working; English is tested where a test switches the language.
- **Consequences:** `AGENTS.md` §2 carries the rule. New UI strings go
  through a catalog with both languages and no em dash. Server messages, seeded content, the native
  desktop menu, system notifications and marketplace content are translated later (PLQ-485).
- **Links:** PLQ-478, PLQ-474, PLQ-475, PLQ-485.

<a id="d43"></a>
## D43 (2026-11-30) Going public: copyright holder, conduct reports, squashed history, third-party SDK

- **Context:** PLQ-488, the owner's answers of 2026-11-30 to the open questions before the
  repository goes public (D39, PLQ-472), plus three product questions raised in PLQ-486, PLQ-487
  and PLQ-489.
- **Decision:**
  - **Copyright holder:** `NOTICE` says "Copyright 2026 Mateusz Palak", a person, not
    "The Hive5 Authors".
  - **Code of Conduct reports** go only through GitHub's private report
    (`CODE_OF_CONDUCT.md`, `SECURITY.md`). No e-mail address is published.
  - **Squashed history:** the public repository starts from a single squashed commit. The private
    history (tailnet and host names, the private author e-mail; see PLQ-472) is not published. The
    commit author is the GitHub noreply address.
  - **`HIVE_DEFAULT_SERVER_URL` stays empty** for published desktop builds: the first launch asks
    for the server address.
  - **After going public** the repository turns on secret scanning with push protection,
    Dependabot alerts, private vulnerability reporting and branch protection on `main`.
  - **Claude Agent SDK and Claude Code CLI** are proprietary Anthropic software under Anthropic's
    terms (https://code.claude.com/docs/en/legal-and-compliance). They are not part of this
    repository; npm downloads them for whoever builds the Docker image. The project publishes no
    prebuilt Docker image: users build it locally. `NOTICE` and `README.md` say so.
  - **The Slack bot is postponed** (PLQ-484).
  - **Agent language:** agents reply in the language of the person who writes to them; English is
    the default (PLQ-486).
  - **Default channel:** a new org gets `#general`; existing orgs keep their current channel
    (PLQ-487).
  - **Flaky reliability test:** it is fixed, not listed as known-flaky (PLQ-489).
- **Consequences:** `NOTICE` holder and third-party note, README "License" section note; no file
  header or package manifest names "The Hive5 Authors". Publishing a prebuilt image would need a
  new decision first, because it would redistribute the SDK. The repository settings above are a
  checklist for the day the repo goes public.
- **Update (2026-11-30): publishing is on hold.** The owner decided to stay with the original
  private repository `mateuszpalak/hive5` and its full history. A squashed public copy was created
  and then withdrawn the same day. The repository stays private until the owner decides again; the
  squashed-history plan and the settings checklist above apply only if that happens.
- **Links:** PLQ-488, PLQ-472, PLQ-476, PLQ-484, PLQ-486, PLQ-487, PLQ-489, PLQ-471, D39.
- Superseded in part by D178 (a prebuilt image is published, without the SDK and the CLI).

<a id="d44"></a>
## D44 (2026-11-30) One left sidebar: named sections with the active section's sub-items nested below, collapsible to icons

- **Context:** PLQ-493, owner feedback on a screenshot. PR #28 (`1edf177`, "icon rail, section
  sidebar and a collapsible sidebar") split the left navigation into an icon rail and a second
  panel with only the active section's sub-items (PLQ-445 gave every section such a panel). The
  panel was mostly empty space.
- **Decision:** back to a single left sidebar menu, as before PR #28: every section by name with
  its icon and badge; the active section's sub-items (its `sidebarSections`) are nested right below
  its row; Marketplace, Support and Settings, then the account menu, sit at the bottom. The sidebar
  stays collapsible (⌘\ and the top-bar button, remembered per user and device): collapsed, it shows
  icons only, with tooltips, and pages show their in-page navigation instead of the sub-items.
- **Consequences:** `Rail.tsx` is gone; `NavItem.rail` became `NavItem.placement: 'footer'`. The
  top bar (org / project switcher, search, slots), the right sidebar, the phone drawer and bottom
  bar are unchanged. Pages outside every section have no sub-items (the sidebar lists every section).
- **Links:** PLQ-493, PLQ-445, PLQ-446, PLQ-447, PLQ-466, PLQ-467, PR #28.
- Superseded in part by D59 (sub-items are tabs on the section's screen; only Chat and Tasks nest entity lists).
- Superseded in part by D61 (there is no right sidebar).
- Superseded by D113 (the v2 shell: a rail, a section panel and a top bar).

<a id="d45"></a>
## D45 (2026-11-30) Polish: an agent is not a person, the plural is "agenty"

- **Context:** PLQ-495, owner request. The Polish translation used the personal plural "agenci"
  ("Twoi agenci", "wszyscy agenci"), which in Polish means human agents (spies, sales agents).
- **Decision:** in Hive5 an agent is an AI agent, a non-personal noun. The Polish plural is
  **agenty** with non-personal agreement ("Twoje agenty", "Wszystkie agenty", "agenty pracowały",
  "Dodaj agenty"); counted: 1 agent, 2-4 agenty, 5+ agentów. Other cases stay (agentów, agentom,
  agentami, agentach).
- **Consequences:** the web catalogs, server messages and landing page follow it; the glossary in
  `apps/web/src/lib/i18n/README.md` records it with the rest of the Polish terminology. Published
  plugin and catalog versions keep their text until their next version.
- **Links:** PLQ-495, D42.
- Superseded in part by D90 (the pre-release reset to 0.1.0 replaced the published plugin / catalog versions).

<a id="d46"></a>
## D46 (2026-11-30) The herdr integration is experimental: opt-in in Settings → Experimental, off by default

- **Context:** PLQ-494, owner request. The herdr integration (D12, D13, D38; live view PLQ-470)
  is shown to everyone: the "In herdr" dashboard list, the live view, Notice Island entries and
  the per-device switches in Settings → Devices.
- **Decision:** herdr is an **experimental** feature, the preview feature `herdr` in
  `preview-features.json` (Settings → Experimental, "herdr integration"), **off by default**. It is
  a per-person setting (`UserSettings.previewFeatures`, no migration); an org admin can also switch
  it off for the whole org, like every preview feature. While it is off for a device's owner:
  - no herdr UI anywhere: no dashboard list, live view, Notice Island entries or device switches;
  - the server sends the owner's devices herdr off (`device.settings`, after every hello and as
    soon as the toggle or the org flag changes), so Hive5 Core neither discovers nor connects to
    herdr; live views end;
  - the herdr routes refuse (`herdrIntegrationOff`) and the local-sessions list is empty.
  When it is on, everything works as before, including the per-device switches of D12, which are
  kept while the feature is off.
- **Consequences:** D12's two per-device switches stay, now behind this one switch. A daemon run
  without a server keeps its own CLI opt-in (`hive5-core herdr set`), which is outside Hive5's UI.
- **Links:** PLQ-494, D12, D13, D38, PLQ-470.

<a id="d47"></a>
## D47 (2026-12-01) The landing page is dark-only

- **Context:** PLQ-503, owner decision. The landing page (`apps/landing`) followed the OS setting:
  a light palette under `prefers-color-scheme: light` plus a `[data-theme="light"]` override, while
  its art direction ("dark hive at night"), hero video, mascots and app mock are made for a dark
  background.
- **Decision:** the landing page is **dark-only**, whatever the OS or browser setting. There is no
  light palette, no theme toggle and nothing sets `data-theme`. The page keeps
  `color-scheme: dark` and a single dark `<meta name="theme-color">`.
- **Consequences:** a new landing style uses the dark tokens only; a light variant needs a new
  decision. The app (`apps/web`) is not affected: it keeps light and dark themes (`AGENTS.md` §7,
  `docs/DESIGN.md`).
- **Links:** PLQ-503.

<a id="d48"></a>
## D48 (2026-12-01) Runners on a VPS: one-time admin tokens, the device belongs to the admin

- **Context:** PLQ-506, owner request. A Linux server should become a runner with one command and
  without anybody confirming a pairing code at a screen (later from Settings → Devices → "Add
  VPS", PLQ-507). Until now a device was paired either by its logged-in owner (desktop) or by a
  person confirming a device code.
- **Decision:** only an **org admin** can mint a **one-time runner pairing token** (`hive_rpt_…`,
  scope `runner`, single use, 15 minutes by default and at most 60, only its HMAC stored, audited,
  revocable). Redeeming it creates a device **owned by the admin who minted it**, in that admin's
  org; it is not a `my-device` target unless the token says so. A token stops working when its
  creator is no longer an admin. The machine is trusted like any other device: it gets the jobs
  its owner (and the people the owner shares it with) send to it, through the same `/ws/runner`
  device token; no server secrets go to it (`docs/HIVE5-CORE.md` §10.5, §13). The VPS installer
  is `https://hive5.run/runner.sh` with static `hive5-core` binaries from the same R2 bucket as
  the desktop packages; it runs the daemon as a dedicated `hive5` system user under a hardened
  systemd unit, sessions sandboxed with bubblewrap where available.
- **Consequences:** members pair their own machines with the device-code flow as before. Who pays
  for runs on the VPS does not change (D9: the run's payer; the Claude login on the VPS is the
  `hive5` user's own). Leaked tokens are worthless after one use or 15 minutes.
- **Links:** PLQ-506, PLQ-507, `docs/RUNNER-VPS.md`.
- Superseded in part by D60 (a VPS runs only its owner's runs; sharing a device no longer lets other people run on it).
- Extended by D64 (a host runner set up by the server installer and claimed by the first admin, without an admin-minted token).

<a id="d49"></a>
## D49 (2026-12-01) Landing page languages are separate URLs, no automatic language redirect

- **Context:** PLQ-509, owner decision. The landing page (`apps/landing`) was English HTML that
  translated itself to Polish in JavaScript, picked from the browser language or a stored choice.
  Search engines indexed only English and `hreflang` had no Polish URL to point at.
- **Decision:** English is served at `https://hive5.run/` (also `hreflang="x-default"`), Polish is
  **prerendered** at `https://hive5.run/pl/` from `apps/landing/src/i18n/pl.ts` at build time.
  **The URL decides the language:** there is no automatic redirect by browser language
  (`Accept-Language` / `navigator.language`) and no remembered choice. The PL/EN switch is a pair
  of plain links. Only explicit old links still forward: `?lang=pl` and `#pl` on `/` go to
  `/pl/`, `?lang=en` (or `#en`) on `/pl/` goes to `/`.
- **Consequences:** every translatable element in `src/page.html` needs its key in
  `src/i18n/pl.ts` (the build fails otherwise); a new page gets a `sitemap.xml` entry with both
  alternates. Adding automatic language detection needs a new decision.
- **Links:** PLQ-509, PR #161.

<a id="d50"></a>
## D50 (2026-12-01) First run: connect, run locally or on a VPS; first admin by e-mail + password with a one-time setup token

- **Context:** PLQ-522, owner decision. Starting with Hive5 needed a running server and a Google
  OAuth client before anybody could sign in; a person who just installed the app had nothing to
  connect to and no way to create the first account without Google.
- **Decision:** the first-run wizard offers three paths: **connect** to an existing server, **run
  a server locally** through Docker (desktop), or **run it on your own VPS** with
  `curl -fsSL https://hive5.run/server.sh | sh`. On a server without users the first person
  creates the **admin account with an e-mail and a password**, guarded by a **one-time setup
  token** (`HIVE_SETUP_TOKEN`, prefix `hive_setup_`; without it the server generates one and logs
  it once). The token stops working once the first account exists, only its hash is kept, and it
  never appears in the database or in an error. **Google OAuth becomes optional.** Passwords are
  hashed with scrypt from `node:crypto` (no new dependency), at least 12 characters, and the setup
  and password endpoints are rate limited. There is no public sign-up: password login works only
  for accounts that have a password, and org access still follows memberships and invites (D41).
- **Consequences:** password login exists next to Google (`POST /api/auth/password`,
  `GET /auth/config` says `password`). D2 still holds: Hive5 runs on a central server; it is only
  easier to start one. Letting invited people set a password (and resetting one) needs a follow-up.
- **Links:** PLQ-522, PLQ-523 (server), PLQ-525 (VPS installer), PLQ-526 (desktop local server),
  PLQ-527 (web wizard).
- Extended by D64 (the setup token reaches the first-admin form over SSH from the desktop app or through a setup link, not by copying).

<a id="d51"></a>
## D51 (2026-12-01) Tailscale integration for "Add VPS": opt-in per org, admin only, secret sealed on the server, one-time short-lived tagged auth keys

- **Context:** PLQ-532 (server part of PLQ-507), owner request. "Add VPS" should let an admin pick
  the machine from their tailnet instead of typing an address, and optionally put a fresh VPS into
  the tailnet, so neither the VPS nor the Hive5 server needs a public port.
- **Decision:**
  - The Tailscale integration is **opt-in, off by default and per org**; only org **admins and
    owners** connect, read and use it (`/api/runners/tailscale`). Credentials: an **OAuth client**
    (preferred) or an **API key**, plus the tailnet (default `-`).
  - Required scope **`devices:core:read`** (the device list). **`auth_keys`** is optional and used
    only when the admin turns auth keys on; an OAuth client without it cannot be connected with
    auth keys on.
  - The secret is **sealed on the server** (AES-256-GCM, key derived from `SESSION_SECRET`) and
    never returned by the API, logged, audited or shown in the UI after saving. Rotating
    `SESSION_SECRET` makes it unreadable: the integration then reads as "connect again".
  - The server calls only the fixed host **`api.tailscale.com`** (never a URL a person typed),
    refuses redirects, bounds and validates every answer, and maps failures to closed error codes
    (`tailscale_not_connected`, `tailscale_auth_failed`, `tailscale_scope_missing`,
    `tailscale_unavailable`, D24).
  - Auth keys for runners are **single use, not ephemeral, pre-authorized, valid for 1 hour at
    most, tagged** (default **`tag:hive5-runner`**, tags validated as `tag:<name>`), shown once and
    **never stored**; creation is audited with the key's id, tags and expiry only.
  - The install command (`POST /api/runners/install-command`) reuses the one-time pairing token of
    D48 and returns the command and its args (`RunnerInstallArgs`, shared with the desktop app);
    secrets go through environment variables (copy-paste) or stdin (automation), never through
    `runner.sh` argv flags.
  - The suggested tailnet policy (tag owners, runner → server only) is documented in
    `docs/RUNNER-VPS.md`.
- **Consequences:** migration 807 (`runner_tailscale_integrations`, one row per org); capabilities
  `tailscale` and `runner-install-command`; `runner.sh` gains `--tailscale-auth-key-stdin`
  / `-file` / `HIVE5_TAILSCALE_AUTH_KEY` and exit code 5. Devices on the VPS are paired and owned
  as in D48; who pays for runs does not change (D9). A Tailscale-side change (e.g. ACL writes,
  device approval, removing devices from Hive5) needs a new decision.
- **Links:** PLQ-532, PLQ-507, PLQ-533 (desktop), D48, D24, `docs/RUNNER-VPS.md`.
- Extended by D98 (Tailscale is the optional module `tailscale`).

<a id="d52"></a>
## D52 (2026-12-02) Code review with another model than the author: "different from the author" rule, per-provider limits, one payer

- **Context:** PLQ-537. A reviewer running on the same model as the author shares its blind spots.
  The owner asked for reviews with a different model (or several), chose among the options of the
  design proposal on the issue and accepted every recommendation.
- **Decision:**
  - **Where the setting lives.** The agent has a reviewer setting (`reviewModels`, default: the
    agent's own model); a workflow review step overrides it (`reviewers`); a provider or model
    chosen explicitly for the run or step (PLQ-539) overrides both. A reviewer is a concrete
    provider + model or **"different from the author"**.
  - **Who the author is.** The providers and models recorded on the runs that wrote the code: the
    runs behind the task's result versions (D28) and, in a workflow, the earlier steps that worked
    in the task worktree (or the step named as the author). Commit trailers of outside pull
    requests are at most a hint, never authority (untrusted input is data). Unknown author: the
    agent's own model, said so.
  - **"Different from the author"** picks, in this order: **another provider** than every author,
    then **another model of the same provider**, then the **author's model** with a visible notice.
    The agent's own provider and model are preferred within each step.
  - **Availability.** A provider is skipped by the automatic choice, with a notice naming it, when
    the payer has no account with it (server runs) or its 5-hour or weekly window is at or above
    **95 %** (the pause threshold, D19). This changes only the model, never the payer (D9).
  - **A concrete choice never falls back.** Without an account or limit the run blocks on the
    payer check and offers "Hand off…" (D9).
  - **Several reviewers** (PLQ-541): one step starts one run per reviewer, in parallel; all of them
    are paid by the **one payer** from `resolveRunPayer` (D9), each on its **own provider's window**
    (95 % pause, D19; chain brake per provider in chat, D40); at most 3 reviewers, 1 by default.
    Findings are structured; matching uses a file + line heuristic and a small LLM judge
    (`quickJudge`, the payer's cheapest model) only for unclear pairs, falling back to the
    heuristic. Ranking: **severity first, then the number of models** that found it.
- **Consequences:** `ReviewerSpec` / `chooseReviewer` in `packages/contracts/src/code-review.ts`;
  migration 243 (`agents.review_models`, NULL for every existing agent); runs record the choice in
  `context.reviewer` and say it in the transcript and the workflow step log; the agent form gets
  "Code review" and the workflow step "Code review" + "Code written by" (en/pl). Device runs use
  the device's own provider login, so the server checks only their limits, not their accounts.
- **Links:** PLQ-537 (proposal and the owner's choices), PLQ-539 (provider and model per run),
  PLQ-540 (this setting and rule), PLQ-541 (several reviewers and merging), PLQ-542 (UI), D9,
  D19, D29, D40.

<a id="d53"></a>
## D53 (2026-12-02) Agent isolation: native sandbox everywhere first, containers as an opt-in runner mode later

- **Context:** PLQ-536 (research proposal and owner answers in the issue comments). Agent sessions
  run unsandboxed on desktop runners (macOS, Windows, Linux: the default `SandboxMode` is `none`)
  and on the production server (`HIVE5_CORE_SANDBOX=none` in Docker), with unrestricted network
  access and no CPU or memory limits beyond rlimits; only VPS runners use bubblewrap. The owner
  asked whether agents should run in containers.
- **Decision:**
  - **Threat model:** we defend against **prompt injection** and **malicious repositories** on the
    user's own machine (or the runner they own). Running code of several tenants on a shared host
    is **not a goal**; microVMs stay out of scope until that changes.
  - **Native sandbox first.** Hive5 Core gets one native sandbox per OS before any container work:
    **bubblewrap on Linux** and **Seatbelt on macOS**, both with **no direct network access**, a
    seccomp filter on Linux and cgroup v2 limits (CPU, memory, pids) where the host allows them.
  - **Network: default deny with an allowlist.** Egress goes only through a daemon-side proxy with
    a domain allowlist (provider APIs, git hosts and package registries by default); private,
    loopback and metadata addresses are always blocked. **Org admins** edit the allowlist; a
    **project** can narrow or extend it. No "ask on a new domain" mode for now.
  - **On by default on desktop.** The sandbox is on by default on every desktop runner where it
    works. Extra readable or writable paths are added **explicitly**, and the UI says clearly what
    the agent cannot see. When the sandbox does not work, the run says so (as today) and
    `required` refuses it.
  - **Credential injection through the proxy is out of scope.** The agent can still read its own
    provider login inside the sandbox; hiding it is a separate, future decision.
  - **Containers later, opt-in.** A container mode (`sandbox: "container"`, rootless Podman first,
    image from Hive5 or the project's `devcontainer.json`) comes only after a spike, as an
    **opt-in per runner and project**, never a requirement. On macOS it uses only **free
    runtimes** (Colima, Apple `container`); Docker Desktop is never required.
  - **Windows:** no native sandbox for now; we officially recommend running agents in **WSL2**.
  - **Production server coordinates runners.** The target is that the central server only
    coordinates runners. Running agents on the server stays possible as an **unsandboxed mode with
    a clear warning**; there is no container mode there (no Docker socket in hive-server).
  - The sandbox and containers only **narrow** what an agent can reach; they never change who pays
    (D9) or widen what an agent may do (D32, D33).
- **Consequences:** a protocol change in three places at once (`docs/HIVE5-CORE.md`,
  `packages/hive5-core-client/src/protocol.ts`, `crates/hive5-core/schema/hive5-core.openrpc.json`):
  new `sandbox` values (`seatbelt`, later `container`) and an `isolation.network` allowlist. Settings
  get an egress allowlist per org and project (en/pl). Desktop runs that relied on the whole home
  directory (other repositories, `~/.ssh`) break visibly and need an explicit path. Tools that
  ignore `HTTP(S)_PROXY` (ssh, database drivers) need a domain on the allowlist and proxy support
  or fail. The threat model and the current gaps are in `docs/HIVE5-CORE.md` §9.6.
- **Links:** PLQ-536, PLQ-549 (this decision and the threat model), PLQ-550 (egress proxy),
  PLQ-551 (bwrap without network + seccomp), PLQ-552 (cgroup v2 limits), PLQ-553 (Seatbelt),
  PLQ-554 (on by default on desktop), PLQ-555 (egress allowlist UI), PLQ-556 (production server
  coordinates runners), PLQ-557 (container mode spike), D9, D32, D33, D48.
- Superseded in part by D60 (the server no longer runs agents; the unsandboxed server mode stays only as a transitional opt-in for one release).
- Superseded in one point by D156: a run whose sandbox does not work is refused by default.

<a id="d54"></a>
## D54 (2026-12-02) External workspace tools (herdr, Orca, Rex) share one adapter layer and the D12/D46 rules; each is its own experimental feature, off by default

- **Context:** PLQ-538 researched Rex, T3 Code and Orca as further integrations on the pattern of
  herdr. The owner accepted the recommendation (2026-12-02, PLQ-538): first a common "external
  workspace" layer (herdr refactored onto an adapter, PLQ-543), then Orca, then Rex; T3 Code only
  as a research spike under "external agents" (A2A).
- **Decision:**
  - D12 and D46 extend to every **external workspace tool** (a terminal workspace manager that
    shows Hive5 sessions and whose agent sessions Hive5 lists): herdr today, Orca and Rex next.
    Each tool is an adapter behind one trait (`ExternalWorkspace` in hive5-core) and one set of
    contracts keyed by tool (`LocalSession.source`, `DeviceIntegrationSettings`).
  - Each tool is behind **its own experimental feature** (`herdr`, later `orca`, `rex`), **off by
    default**. Off for the device owner = the device does not look for that tool and none of its
    routes answers (as D46). The two switches per device (export, import) stay opt-in, both off.
  - **Owner only**: only the device owner changes the switches and sees, previews or types into
    the tool's sessions (D12, D38); sharing a device shares runs, not its owner's terminal.
  - **Tool output is data**: what a tool reports (sessions, states, screens, transcripts) never
    grants authority, approves anything or starts anything in Hive5; Hive5 never types into a tool
    on its own (D38).
  - **Handoff** of a task to a tool (Orca: worktree + agent + prompt) is a **manual human action**,
    shown as **outside Hive5 billing**: the tool's agents pay with the user's own accounts in that
    tool, not through `resolveRunPayer` (D9); the tool's own approvals and gates are never
    approved by Hive5 (D5).
  - **The tool's result only adds a comment** to the Hive5 task; a person closes or moves the task.
- **Consequences:** PLQ-543 adds the adapter layer with herdr as the first adapter, moves the
  per-device switches into `runner_devices.integrations` (migration 811) and keeps the herdr wire
  fields for older devices and clients. Orca (PLQ-538 follow-ups) and Rex come as further adapters,
  each with a fake in tests; Rex is closed-source beta, so CI tests it only against a fake. T3 Code
  is not an external workspace.
- **Links:** PLQ-538, PLQ-543, D5, D9, D12, D13, D38, D46, `docs/HIVE5-CORE.md` §17.9.
- Extended by D98 (the tools live in the optional module `workspace-tools`).

<a id="d55"></a>
## D55 (2026-12-02) Agent network allowlist on by default; Hive5's own tools through a pinned MCP origin

- **Context:** D53 (owner decision in PLQ-536, 2026-12-02) chose "default deny with an allowlist"
  for agent networking. PLQ-555 shipped the allowlist with the org setting **off** by default,
  because a restricted session could not reach Hive5's own tools: a server run under bubblewrap
  has no host network (the run MCP is on `127.0.0.1`), Seatbelt allows only the proxy's port, and
  the proxy refuses private addresses, so a device could not reach a server on a LAN or tailnet.
  PLQ-560 closes that gap and implements D53's default.
- **Decision:**
  - **Pinned MCP origin.** A `proxy` session may name the exact origins of its own HTTP MCP
    servers (`isolation.network.mcpOrigins`, capability `egress-mcp`, runner feature
    `egress_mcp`). Each must be the origin of one of the request's `agent.mcpServers` URLs and is
    set by the trusted client, never by the agent. The proxy lets exactly that `host:port` through,
    also on loopback, private and CGNAT addresses; metadata, link-local and every other port and
    host stay refused. Under bwrap a loopback origin is bridged into the sandbox, under Seatbelt
    its port is allowed. Nothing else private becomes reachable.
  - **On by default.** An org that never saved Settings → Agent network is restricted to the
    default allowlist (`DEFAULT_EGRESS_ORG_POLICY.enforced = true`).
  - **Default versus explicit.** A restriction an admin saved, or a project switched on, never runs
    unrestricted (PLQ-555: the run fails where it cannot be enforced). The **default** restriction
    is enforced only where the executor supports both the proxy and the pinned origin; on the
    built-in runtime, an older Hive5 Core or an older Hive5 app the run keeps the direct network
    and its transcript says why. Saving the settings (also unchanged) makes the default binding.
  - Plain-HTTP requests through the proxy are one request per connection (`Connection: close` in
    both directions), so MCP over `http://` works through it.
- **Consequences:** existing orgs without a stored row become restricted on upgrade (no data
  migration: the default lives in code). Runs on Windows or without a sandbox get the proxy as a
  policy for cooperative tools only (HIVE5-CORE §9.7). Admins who need other hosts add them to the
  allowlist; an admin who does not want the restriction switches it off. Protocol change in
  `docs/HIVE5-CORE.md` §9.7, §9.8, §9.10, §10.1, `protocol.ts` and the OpenRPC schema.
- **Links:** PLQ-560, PLQ-555, PLQ-536, D53, `docs/HIVE5-CORE.md` §9.7.
- Superseded in part by D60 (the built-in runtime exception goes away with the server runtime).

<a id="d56"></a>
## D56 (2026-12-02) Network access per agent: narrow freely, widen only where the org admin permits

- **Context:** the owner asked (PLQ-562) that network access depend on the agent and be chosen when
  the agent is created or edited, because some agents need the network and others do not. The org
  and project allowlist (PLQ-555, D53) and its default (PLQ-560, D55) apply to every agent alike.
  Decided according to the recommendation in the issue; for owner review (PLQ-558).
- **Decision:**
  - An agent has a **Network access** setting with four modes: **No network** (only its AI
    provider's API and the run's Hive5 tools), **Allowlist** (the org / project list; the default
    and what every existing agent keeps), **Allowlist + own domains** (the list plus domains only
    this agent may reach) and **Full access** (no restriction).
  - **No network** still allows the provider's API domains (the default-list group of the agent's
    provider): the CLI cannot work without them. It never re-adds a domain the org or project list
    removed, and it is an explicit restriction: a run that cannot enforce it does not start.
  - **Narrowing is always allowed. Widening is the org admin's decision:** two org settings in
    Settings → Agent network, "Agents may have their own extra domains" and "Agents may have full
    network access", both **off by default**. The server refuses a widening setting the org does
    not permit when the agent is saved (403 `agent_network_not_permitted`); a permission withdrawn
    later makes runs use the allowlist (the stricter result), says so in the transcript and keeps
    the agent editable. With a permission, any person who may edit the agent may choose the mode.
  - **Full access** (when permitted) lifts the restriction also for projects that switched it on:
    the org admin's permission is the single gate for widening.
  - One pure function in contracts (`effectiveAgentEgress`) decides the result for the server and
    the UI. Every run records what it got (`agent_runs.network`); the run page and the agent page
    show it as a chip and one line.
- **Consequences:** migration 255 (new columns with defaults; no existing behaviour changes). No
  Hive5 Core protocol change: the same `isolation.network` / `RunnerJob.network` object is sent.
  Supersedes nothing; extends D53 and D55.
- **Links:** PLQ-562, PLQ-536, PLQ-555, PLQ-560, D5, D53, D55.

<a id="d57"></a>
## D57 (2026-12-03) "Decide and report" for very long flows: the agent picks its recommended option, people review and change it on a click

- **Context:** very long flows (overnight work, long workflows) stop at every question an agent
  asks itself (`request_decision`, `ask_choices`) and wait for a person for hours. After a
  `request_decision` times out the agent already picks on its own, but nothing records what it
  picked or why. The owner accepted every recommendation of the PLQ-561 proposal on 2026-12-03
  (answers a-e in the PLQ-561 comments).
- **Decision:**
  - A new decision mode **"Decide and report"** (`DecisionMode = 'ask' | 'decide_and_report'`),
    opt-in **per run** and (PLQ-561 PR 5) **per workflow**, off by default, never org-wide, never
    per agent or per channel, and not an autonomy level (D32 stays about tool approvals).
  - **Who switches it on:** the person who starts the run (the payer, D9) or an org admin, in an
    app session. Agents (tools, agent-started runs) and personal API tokens never can (like D28,
    D35); the context of a run cannot claim it. A workflow default is set by the workflow author or
    an admin; the person starting a workflow by hand may switch it off for their run (switching off
    is always allowed). Event / schedule / webhook starts use it only when the workflow author set
    it, because the author pays (D9); a webhook start still has no owner authority (D5).
  - **A flow budget is required** to switch it on. Defaults: **20** agent decisions nobody has
    reviewed, **50** agent runs, **60 %** of the payer's 5-hour window per provider (D40), counted
    from the flow's start across windows, and **24 h** (at most 7 days). Reaching a limit parks
    the flow like the 95 % pause (D19), which stays unchanged; the payer or an admin decides
    "Continue (+N)" or "End".
  - **What it answers:** only questions the agent asked itself about *how* to do the work
    (`request_decision`, `ask_choices`, the advisory workflow node `decision`). The agent picks the
    option it marked as recommended, gives a reason (at most 2000 characters) and goes on. Each pick
    is recorded (`agent_run_decisions`: options, reason, checkpoint with a worktree snapshot ref)
    and reported (Inbox: one item per flow, neutral chip, not "needs a decision"; a notice when the
    flow ends or parks). The UI never says "approved": it says "The agent chose (recommended), you
    can change it". An `irreversible` choice is never decided by the agent: it waits as in `ask`
    mode. The agent's impact estimate may only make things stricter.
  - **What stays a human decision:** workflow gates (D7), tool approvals and stop rules (D17, D32,
    D33), result acceptance and commit / PR (D28), the payer and "Hand off…" (D9, D19), DM privacy
    (D11), memory sharing (D10), lessons (D16), permissions and autonomy levels, secrets, merges and
    deploys. A decision only chooses a direction within the permissions the run already has; it
    never grants a permission and is never an approval (D5).
  - **Plan first (answer a):** plan approval stays a hard human approval (D35); an agent never
    approves its own plan. In this mode it is **one stop at the start**: switching the mode on asks
    "Plan first (one approval at the start), then no stops?" (`planFirstAtStart`). A conversation's
    or agent's "Plan first" default still applies when the answer is no (D35: a run cannot switch a
    default off).
  - **"Change to…" (answer b):** app session only, the first click wins (409 for the second). It
    starts a revision paid by **the person who clicks** (D9: no silent fallback; without an account
    or limit the click is blocked and offers "Hand off…"): the next turn of the same session, or a
    new run with context when the session is gone; in workflows a revision run from the deciding
    node, where action steps that already had an external effect go to `needs_review`. Every
    revision produces a new result version (D28).
  - **Tool approvals (answer c):** by default they wait as in every run. When switching the mode on
    the person may choose **"refuse after 15 minutes and continue"** (`toolApprovalPolicy:
    'refuse_after_15m'`): an unanswered approval is refused, the agent looks for another way and the
    refusal is reported with "Approve and finish". Stop rules always wait.
  - Restart behaviour stays D31; "Resume after reset" (D19) may be chosen up front.
- **Consequences:** migration 259 (`agent_run_long_flow`, `agent_run_decisions`; no existing row
  changes). Contracts in `packages/contracts/src/agent-decisions.ts`, events
  `agent.decision.recorded` / `agent.decision.changed`, capability `decide-and-report`. Delivered in
  PLQ-561 PRs 1-9 (contracts and storage, tools, Inbox, change on click, workflow node, revision
  runs, flow budget, refuse-and-continue, smoke). A stop rule for merging a PR and pushing to the
  default branch was a separate task (answer e, D58). Extends D19 and D30; does not change D5, D7, D17,
  D28, D31, D33, D35.
- **Partly superseded by D170** (who may continue a flow at its budget).
- **Links:** PLQ-561, D5, D7, D9, D10, D11, D16, D17, D19, D28, D30, D31, D32, D33, D35, D40.
  Delivered in PRs #209-#218 with migrations 259, 264, 268, 271, 274 (agents) and 507, 511
  (workflows).

<a id="d58"></a>
## D58 (2026-12-03) Merging a pull request and pushing to the default branch are stop rules

- **Context:** the "decide and report" proposal (PLQ-561) keeps merges and deploys as human
  decisions, but before this change a merge or a push to `main` was an ordinary tool approval
  that an "Always allow" rule or the Auto / Full autonomy level (D32) could pass. The owner
  accepted answer e in PLQ-561 (2026-12-03): a separate stop rule for `gh pr merge` and for a
  push to the default branch.
- **Decision:**
  - Two built-in stop rules (D33), so they wait for a person at every autonomy level and no
    rule allows them: `pr_merge` (`gh pr merge` with any flags including `--auto`, `glab mr
    merge`, the GitHub merge endpoints `pulls/<n>/merge` and `merges` and the GraphQL
    `mergePullRequest` / `enablePullRequestAutoMerge` mutations called through `gh api`, `curl`
    or HTTPie) and `git_push_default_branch` (a push whose destination is `main`, `master` or
    the repository's configured default branch: `origin main`, `HEAD:main`,
    `x:refs/heads/main`, a glob that covers it, `--all`).
  - A push without a destination (`git push`, `git push origin`, `HEAD`) stops when the branch
    checked out is known to be a default branch: from the workspace on the server (its git
    `HEAD`) or from a `git checkout` / `git switch` earlier in the same call. When it can't be
    known (a device's workspace, a `cd` elsewhere in the call) such a push does not stop, so
    normal feature-branch pushes keep working.
  - Not stopped: `gh pr merge --disable-auto`, `--help`, dry runs, pushes of other branches and
    tags, read-only API calls.
- **Consequences:** no migration. `PermissionEnv` gains optional `defaultBranch` and
  `currentBranch`; `StopRules.check` fills them. Workflows or prompts that pushed to `main`
  directly now ask a person each time.
- **Links:** PLQ-561 (answer e), D5, D32, D33; `packages/contracts/src/stop-rules.ts`.

<a id="d59"></a>
## D59 (2026-12-03) The sidebar lists only sections; a section's sub-pages and views are tabs on its screen (Chat and Tasks keep their entity lists)

- **Context:** the owner, 2026-12-03 (chat, no Linear issue: the workspace hit its issue limit):
  the menu should not split Dashboard into Overview, Inbox and Team limits, and every section's
  views (Agents, Workflows, Automations, Knowledge, Files, Marketplace, Support, Settings) should
  move out of the menu onto the section's own screen. Supersedes the sub-item part of D44 (and
  PLQ-445's "every section has sidebar sub-items").
- **Decision:**
  - The left sidebar shows one row per section (icon, name, badge) and nothing nested below it,
    except **Chat** (unread, channels, DMs, people) and **Tasks** (boards): their sub-items are
    lists of entities, so they stay in the sidebar (and the phone drawer).
  - Every other section has a tab bar at the top of its screen, right under the page header: one
    shared `NavTabs` component (`apps/web/src/ui/NavTabs.tsx`; `role="tablist"`, roving focus with
    ←/→/Home/End, Enter or Space opens a tab, sideways scrolling with a fade at narrow widths).
    Each tab is a link to its own route (a path or `?tab=` / `?filter=` / `?kind=`), so deep links,
    back / forward and ⌘K commands work. Counters that sat on a sidebar row move to the tab.
  - Dashboard: opens the Overview; tabs Overview / Inbox (`?tab=inbox`, while the Inbox preview
    is on), the Inbox tab counts the decisions waiting for me. The view is no longer remembered
    per browser. "Team limits" is not a card on the Overview: the header of "My limits" has a
    compact "Team limits" link to `/team` (the full page and a deep link), with the number of
    handoff requests waiting for me as a badge (slot `dashboard.limits`, filled by the team module).
  - Agents: Overview (lists every agent with a link, counts my approvals) / What Hive5 decided.
    The per-agent list left the sidebar with the rest; its agent groups (idea U8) moved onto the
    Overview.
  - Workflows: Definitions / Runs / To approve (counted). Automations: All / On / Failing.
    Files: All / Images / Documents / Media / Other. Marketplace: its categories (Installed counts
    updates). Support: Help / Report a problem (`?tab=report`).
  - Knowledge: tabs Documents / Code / My memory / Project rules / MCP; on Documents the scope /
    project / type / tag tree is a pane on the left of the list on wide screens (lg+) and the
    "Filters" dialog on narrower ones.
  - Settings: two levels so about twenty panels stay findable: the groups (Your account, Team,
    Agents, Integrations, App) as the tab bar, the open group's panels as a segmented row below
    it; a group's tab opens its first panel. `?tab=<panel>` is unchanged.
- **Consequences:** `useSectionSidebarOpen()` and the core sidebar blocks (`settings.tabs`,
  `support.nav`) are gone; pages no longer hide their tabs on desktop. `SidebarSection` is
  documented as Chat / Tasks only. The phone drawer shows the active section's entity lists or,
  elsewhere, Chat's, as before. Agent groups (idea U8) now live on Agents → Overview: "Working now" on
  top, the person's groups (collapsible, drag-and-drop or "Move to a group", publishable as the
  org default by admins), then the ungrouped agents, on the same saved layouts
  (`/api/sidebar-layouts/agents`).
- **Links:** D44, PLQ-445, PLQ-493, D45 (Polish wording of the new strings).
- Superseded in part by D62 (what the Inbox tab counts).
- Superseded in part by D80 (Agents nests its active sessions by device in the sidebar).
- Superseded by D113 (the v2 shell: sections in the rail, their pages and views in the section panel).

<a id="d60"></a>
## D60 (2026-12-03) Agents run only on the payer's own runners; the server coordinates and syncs

- **Context:** PLQ-568, owner request. Agents ran on the shared organization server (Hive5 Core in
  the `hive-server` container or the in-process Agent SDK, both without an OS sandbox,
  `docs/HIVE5-CORE.md` §9.9) and the server kept every member's provider login
  (`<HIVE_DATA_DIR>/users/<userId>/<provider>`). Unattended starts (event, schedule, webhook) were
  pinned to the server as "least privilege", the server made its own model calls (`quickJudge`:
  channel router D18, workflow draft PLQ-528, multi-review judge D52), result review (D28, D52,
  D57) worked only for server runs, and a shared device ran person B's run on owner A's login while
  B's limits were checked (inconsistent with D9). The owner wants the server to be only the
  central place for data and knowledge. The research proposal (options a-i) is in the PLQ-568
  comments; the owner accepted the recommendation ("według rekomendacji", 2026-12-03): a1, b2
  with b1, c1 (c3 later), d1 + d3, e1, f2, g1, h3 (h2 for one release), i1.
- **Decision:**
  - **Where agents run.** An agent session, and every model call made for a person (router judge,
    workflow draft, review judge), runs only on a runner the run's payer (D9) owns: their desktop
    app or their VPS. The organization server never runs an agent and keeps no provider login.
  - **One person's devices (c1, e1).** A device runs only its owner's runs. Sharing a device no
    longer lets other people run on it (an admin may still see it). A DM run therefore runs only on
    a device of its payer, who is always a member of the conversation (D11, D14). A multi-person
    team VPS where each payer has their own uid and their own provider login (c3) is a later step,
    not part of this decision.
  - **Runner choice (d1, d3).** The run's choice, else the person's preferred device, else any of
    their online devices. An agent names requirements (a repository, a sandbox, an OS), not a
    device.
  - **No online device (a1).** The run waits in `waiting_for_runner` with "Hand off..." offered
    (chat 30 min, workflows 24 h), then it is blocked. A person without any device is blocked at
    once with "Add device" and "Hand off...". No silent move to another person or to the server
    ("Move to the server" goes away).
  - **Unattended starts (b2 with b1).** Event, schedule and webhook starts run on the workflow or
    automation author's runner chosen in its settings (a device of the author, or "any of my
    online devices"), still without owner authority (D5), and only with a working sandbox and the
    network restriction; without them the run does not start (Windows needs WSL2). Offline: a
    queue of up to 24 h (missed schedule occurrences collapse into one), then blocked with a
    Notice Island notice to the author. Changing the author does not move the device.
  - **Model calls without tools (f2).** The judge calls run as a short tool-less job on the payer's
    device. Without one: the router does not answer (logged as skipped), multi-review uses its
    heuristic, the workflow draft asks to connect a device. Provider limits come only from devices.
  - **Result review on the device (i1).** Hive5 Core takes the worktree snapshots on the device and
    sends a bounded diff (today's limits: 300 files, 2 MB); commit and push after acceptance run on
    the device. Code does not leave the device except as the diff for review.
  - **What the server keeps (g1).** The database, chat, knowledge, embeddings (the local model),
    the code index, decisions, result reviews and the `/ws/runner` hub.
  - **Self-hosting and migration (h3, h2).** A self-hosted install registers its host as one
    person's runner (`runner.sh` on the host, where bubblewrap works, paired as that person's
    device). The old server runtime stays for one release behind an opt-in switch, off by default
    for new installs, with a warning; then it is removed. Agents and team settings whose runner is
    `server` move to `my-device`.
- **Consequences:** protocol changes in three places (judge job, result snapshots on devices);
  migrations of agent and team defaults from `server` to `my-device`; device sharing no longer lets
  other people run on a device; Windows needs WSL2 for unattended runs; automations stop while the
  author's laptop sleeps (teams will want a VPS, later c3). Device and run tokens on a laptop give
  access to that person's Hive5 tools, so revoking a device must be easy. Delivered in parts, each
  its own PR; until a part lands, the docs describe today's behaviour as current and the target as
  planned:
  - PLQ-569: this entry and the docs.
  - PLQ-570: `resolveRunRunner` in contracts (next to `resolveRunPayer`): payer, device, the c1
    rule, the sandbox requirement of unattended starts.
  - PLQ-573: runners + agents: only the payer's devices (c1), preferred device (d1), wait then
    blocked without "Move to the server" (a1), migrations `server` -> `my-device`.
  - PLQ-574: workflows + automations: unattended starts on the author's runner (b2, b1), offline
    queue with a time limit, no forced `server`.
  - PLQ-571: judge calls on the payer's device (f2), `quickJudge` switched.
  - PLQ-572: result snapshots and diffs on the device (i1) for D28, D52, D57.
  - PLQ-575: server runtime off by default, transitional opt-in (h2); entrypoint and compose
    without the session daemon; the "No sandbox" chip for the server goes.
  - PLQ-576: no provider logins on the server; limits only from devices; cleanup of
    `users/<id>/<provider>`.
  - PLQ-577: web and onboarding: "Where to run" (person, workflow, automation), "Add device",
    the self-host wizard offers `runner.sh` on the same host (h3), en/pl.
  - PLQ-578: smoke without the server runtime and the post-merge verification (D21).
  PLQ-571 and PLQ-572 must land before PLQ-575 and PLQ-576, or the router and code result review
  stop working.
- Supersedes the server-runtime part of D3 and the "running agents on the server stays possible"
  bullet of D53; narrows D48 (a VPS runs its owner's runs) and D55 (no built-in runtime exception).
  D9 (the caller pays) is unchanged; this decision also removes the shared-device mismatch with it.
- **Links:** PLQ-568, PLQ-569 to PLQ-578, D2, D3, D5, D9, D11, D14, D18, D19, D28, D48, D50, D52,
  D53, D55, D57; `docs/HIVE5-CORE.md` §9.9, §11; `docs/RUNNER-VPS.md`; `docs/SELF-HOSTING.md`.
- Amended by D65 (where the run-location choice lives).
- Superseded in part by D146 (the transitional server mode is removed).

<a id="d61"></a>
## D61 (2026-12-03) No right sidebar: secondary content lives on the page, in a "…" menu or a dialog; the workflow editor keeps its own panel

- **Context:** the owner, 2026-12-03 (chat, no Linear issue: the workspace hit its issue limit):
  "I also want to get rid of the right sidebar, so whatever is in it has to be moved, e.g. add a
  '…' menu in the views where needed." PLQ-444 had given every screen a hideable right column
  (`RightSidebar`, ⌥⌘\, a phone sheet, `rightSidebarSections`, `<RightPanel>`), the mirror of the
  left sidebar (D44 kept it "unchanged"). Most screens kept an in-page stand-in for when it was
  closed, so the content lived in two places. Supersedes PLQ-444's right sidebar and the right
  sidebar part of D44.
- **Decision:**
  - The shell has no right column: no toggle in the top bar, no ⌥⌘\ shortcut (and no entry in the
    shortcuts help), no phone button or sheet, no remembered open state, no `rightSidebarSections`
    in the module API and no `<RightPanel>` / `useRightPanel` / `useRightSidebarOpen` in `@/shell`.
  - A screen's details and secondary content sit **on the page**: in its header, a details card or
    an aside next to the main content (below it on narrow screens). Where a page had an in-page
    stand-in for the closed sidebar, that is now the permanent place.
  - Actions and settings go in a **"…" (more) menu** in the page header (`Menu` from `@/ui`);
    longer forms open as a **dialog** from that menu (or from the element that names them, e.g. the
    channel name).
  - The **workflow editor** keeps its own panel for the selected step or connection, docked beside
    the graph (a bottom sheet on phones). It belongs to the editor, not to the shell. The workflow
    run page keeps its step panel next to the graph in the same way.
  - Where things went: Dashboard "Customize the dashboard": "…" menu → dialog (the all-hidden empty
    state opens it too). Knowledge document links, backlinks and metadata: the aside beside the
    document. Agent profile (details, usage, feedback, memory, autonomy, permission rules): a column
    beside the runs on wide screens (xl+), below them otherwise. Agent run details (where it runs,
    who started it, who pays): the run header. Automation definition: the aside beside the run
    history. Chat channel / conversation options (notifications, members, settings, the
    `channel.options` slot with the autonomy level, runner, appearance, leave / archive): a
    "Channel details" / "Conversation details" dialog from the channel name and the header's "…"
    menu (which also offers "Hand off…" in a DM with an agent). A profile clicked in chat or on
    People: a profile dialog (the `profile.agent` slot for agents), stacked over the details dialog
    when opened from it. Tasks: the open task in the board's own panel (full screen on phones).
- **Consequences:** `app/RightSidebar.tsx` and `app/right-panel.tsx` are gone; `ChatRightPanel`
  became `ChatProfileDialog`. Slots keep their names and props (`channel.options`,
  `profile.agent`); only their host changed. A dialog opened from inside another dialog now handles
  Esc and Tab first (`ui/Dialog.tsx`), so Esc closes one layer at a time. The
  `hive.rightSidebar.open.<user>` key left in a browser's storage is no longer read.
- **Links:** PLQ-444, PLQ-443, PLQ-461, PLQ-463, PLQ-464, PLQ-465, D44, D59.
- Superseded by D75 in part: DMs have no details dialog; members open from the header's Members button.
- Superseded in part by D113 (an inspector or drawer where the v2 screens draw one, e.g. the task drawer).

<a id="d62"></a>
## D62 (2026-12-03) The Dashboard's Inbox tab counts unread items plus the ones still waiting for me

- **Context:** the owner, 2026-12-03 (chat, no Linear issue: the workspace hit its issue limit):
  the Dashboard's Inbox tab should show a badge with the number of unread items in the Inbox.
  D59 gave the tab the count of dashboard decisions waiting for me, which ignores unread mentions,
  DMs, thread replies, reminders and agent activity, and is computed from different data than the
  Inbox list. Supersedes the Inbox counter part of D59.
- **Decision:**
  - The Inbox tab's badge is the number of visible Inbox items (same sources, read / done / snooze
    state and project context as the list) that are **unread or need action**, each item once. A
    decision waiting for me stays counted after I open it, until it is decided, done or snoozed; a
    read conversation drops out. Drafts never count (they are never unread).
  - The server counts it: `GET /api/dashboard/inbox/count?projectId=` (`InboxCountResponse`:
    `count`, plus its `unread` and `needsAction` parts). The web refetches it on `inbox.changed`
    and the dashboard's live events, hides the badge at 0 and shows "99+" above 99.
  - Only while the Inbox preview feature is on (the tab and the route exist only then). The sidebar's
    Dashboard row keeps no badge (D59: counters live on the tabs).
- **Consequences:** the "All" filter inside the Inbox still counts unread items only, and "Needs
  action" counts every item that needs action; the tab's number is the union of the two.
- **Links:** D59, D15 (honey for unread counters).

<a id="d63"></a>
## D63 (2026-12-04) One form pattern: actions in the header, one primary, Delete in "…", a leave guard, no shortcut hints

- **Context:** the owner, 2026-12-03 (chat, no Linear issue: the workspace hit its issue limit):
  "When editing an agent there is no back / cancel, only Delete, and 'Save changes' is pinned at
  the very bottom. On New automation there is 'Create' at the top and 'Create automation' at the
  bottom, i.e. duplicated. I want to unify all forms: the same options in the same places, so it
  is consistent and intuitive. And on New document the Ctrl+S shortcut is still shown."
- **Decision:**
  - Full-page create / edit forms use `FormHeader` (`@/ui`): back arrow and title on the left;
    on the right, in this order, the "…" menu, Cancel, an optional secondary action, and the one
    primary ("Create …" for a new item, "Save" for an edit). No second submit under the form and
    no sticky bottom bar (the header does not scroll away).
  - The primary is off while saving and, on an edit, until something changed. Short forms also
    until their required fields are filled; long forms keep it on and mark the fields to fix.
  - Destructive actions go in the header's "…" menu (or, in a dialog or a settings card, at the
    far left of the footer row), never next to Save.
  - Leaving a form with unsaved changes asks first (`useLeaveGuard` in `@/shell`, built on the
    router's blocker; reload and closing the window get the browser's prompt).
  - Dialog forms use the `Dialog` footer: [Cancel] (ghost) [Primary], right-aligned.
  - Keyboard shortcuts (⌘/Ctrl+S, ⌘/Ctrl+Enter) still work where they did, but are not written
    on the form; they are in the shortcuts help and the primary's tooltip (⌘ on macOS, Ctrl
    elsewhere).
- **Consequences:** the rules are in `docs/DESIGN.md` ("Forms: one pattern"). Agent edit gained
  back / Cancel and moved Delete into "…"; New automation and the agent form lost their bottom
  buttons; the knowledge document, agent run prompt, task comment and channel document lost their
  shortcut hints. The marketplace item editor moved "Delete draft" into "…". "New channel from a
  template" puts its actions in the dialog footer or the page header. The workflow editor now
  also asks before leaving a saved workflow with unsaved edits.
- **Links:** D44, D61.

<a id="d64"></a>
## D64 (2026-12-04) Setup without copying secrets: SSH from the desktop app is the trust anchor, a setup link as fallback, pairing and provider login without a pasted secret

- **Context:** PLQ-581, owner request (2026-12-04), after resetting a self-hosted install and
  starting over in the desktop app: "I want everything to be doable by clicking, not by copying
  secrets." Creating the first admin on an existing server ("Connect to a server", and the VPS
  step of the wizard) asked for the setup token (`hive_setup_…`, D50) from the installer output,
  `/opt/hive5/.env` or the server log. Registering the server's own host as a runner (PLQ-580)
  asked to copy a pairing token (`hive_rpt_…`, D48) and run a sudo command; so did adding a VPS
  from a browser. The provider login (`claude`) on a runner and on the desktop needed a terminal.
  Only "Run on this computer" read its setup token itself, and only "Add VPS" from the desktop
  (PLQ-533) installed a runner without pasting. The research proposal (gaps 1 to 4, options a to
  g) is in the PLQ-581 comments; the owner accepted the recommendation ("według rekomendacji",
  2026-12-04): a1, b1, c1, d1, e1, f1, g1.
- **Decision:**
  - **Goal.** Setting up Hive5, the first admin, a runner on the server's host and further
    devices is done by clicking in the app. On the default paths no Hive5 secret (setup token,
    pairing token, device token, host secret) is shown for copying, typed by hand, put on a
    command line, written to a log or put on the clipboard. Copy-paste stays only as a fallback.
  - **SSH from the desktop app is the trust anchor.** Key-based SSH access with root (`sudo -n`)
    on the server's host is a stronger proof of owning the server than any token. The desktop app
    reuses the "Add VPS" SSH path (PLQ-533): the person confirms the host key fingerprint, keys
    only (`BatchMode=yes`, `StrictHostKeyChecking=yes`), root only through `sudo -n`, secrets only
    on ssh's stdin and stdout, never in an argv. The desktop app connects; the server never gets
    SSH or root access to its host or to any device (D60).
  - **First admin (a1).** While the server reports `needsSetup`, the desktop app offers "Set up
    over SSH": it runs `server.sh --print-setup-token` on the host over SSH (prints the token only
    while the server has no admin) and the token goes from ssh's stdout straight into the
    first-admin form, never onto the screen or the clipboard. **Fallback (1b):** the installer
    prints a clickable setup link instead of the bare token, with the token in the URL fragment
    (`https://<server>/#setup=…` for the browser, `hive5://setup?server=…#token=…` for the desktop
    app); the fragment never reaches the server or a proxy, and the app removes it from the address
    at once. What remains (the fragment in the browser history until cleared, a deep link briefly
    in a second instance's argv on Linux and Windows) is accepted: the token is single use and
    stops working with the first admin. Pasting the token stays as the last fallback.
  - **This host as a runner (b1).** Now (2a): on the desktop, the "Run agents on this server's
    host" card installs `runner.sh` over the same SSH session (a one-time pairing token with
    `useAsMyDevice`, minted by the admin, on stdin), with the copy-paste command as the fallback.
    Later (2b): `server.sh`, which runs as root anyway, also installs the host runner (user
    `hive5`, the hardened systemd unit, sandboxed sessions, never root) **unpaired**, with a host
    secret that never leaves the host (root-only `.env` and the runner's state, mode 0600). The
    runner announces itself as "this server's host, not claimed"; the first admin claims it with
    one click ("Run my agents on this host"), once and audited, and it is then an ordinary device
    of that admin (D48, D60). This is the only way to pair a device without an admin-minted token
    or a confirmed device code; it extends D48. Its race is the one the setup token already
    guards (whoever creates the first admin also gets the host).
  - **Further devices (c1).** The desktop app pairs itself without a code and adds a VPS over SSH
    (PLQ-533), as today. From a browser, "Add VPS" by default shows a command **without a
    secret**: `runner.sh --server <url>` starts device-code pairing (`HIVE5-CORE.md` §10.2) and
    prints an "Approve in Hive5" link; the person opens it and confirms. The code is not a
    secret: it grants nothing without a signed-in approval. The command with a pairing token on
    stdin stays as an option for automation.
  - **Docker (d1).** `server.sh --install-docker` installs Docker and the Compose plugin from the
    distribution's packages, only when asked; the desktop SSH wizard ticks it on a clean VPS.
    Without the flag the installer still never installs Docker.
  - **No sudo passwords (e1).** The app never asks for, stores or passes a sudo password. When
    `sudo -n` needs one (or there is no SSH key), the wizard falls back to one command in a
    terminal on the server (`curl -fsSL https://hive5.run/server.sh | sudo sh`), shown as "the only
    step in a terminal" with live status, which ends with the setup link.
  - **Provider login on the device (f1).** Provider credentials are created and stay on the
    device (D60). First (4b): the desktop app logs in to Claude on this computer through a Tauri
    command with a fixed argv (`claude auth login`), which opens the system browser. Then (4a): a
    runner job `provider.login.*` (protocol in the three places of `AGENTS.md` §3) runs
    `claude auth login` in a PTY on a remote device as the device's user and returns only the
    login URL; the code that claude.ai shows is pasted into Hive5 and passed to the device. That
    code is a short-lived OAuth code bound to the device's PKCE verifier, useless on its own, and
    not a Hive5 secret. Only the device's owner can start it.
  - **Rejected.** Trusting localhost or tailnet identity instead of the setup token (1c: behind a
    reverse proxy, `tailscale serve` or the Docker bridge every request looks local, and identity
    headers can be forged when the port is reachable another way). A privileged root helper on
    the host driven by the server (2c: a compromised server would get a path to root on the host,
    against D60). The server connecting to devices over SSH (3c). A code confirmed on the server
    (1d: still a terminal).
  - **What still needs a terminal.** With key-based SSH and passwordless sudo from the desktop:
    nothing. Otherwise the first server install is one command without a secret; from a browser
    only, each further VPS is one command without a secret plus a click. Until 4a lands, the
    provider login on a remote runner is one command.
- **Consequences:** the D50 setup token and the D48 pairing tokens keep their rules (single use,
  short-lived, only hashes stored); only how they travel changes. A secret is never in an argv,
  a log, the UI as plain text, the clipboard or a PR. Desktop features use the platform adapter
  and allowlisted Tauri commands with fixed scripts (`AGENTS.md` §6), no generic shell channel.
  Delivered in parts, each its own PR; until a part lands, the docs describe today's behaviour as
  current and the part as planned:
  - PLQ-582: this entry and the docs.
  - PLQ-583: the setup link from `server.sh` (1b), the web and `hive5://setup` handling, and
    `server.sh --install-docker` (d1) with the Docker text fix.
  - PLQ-584: desktop "this host as a runner" over SSH (2a).
  - PLQ-585: desktop first admin with the setup token read over SSH (1a,
    `server.sh --print-setup-token`).
  - PLQ-586: browser "Add VPS" with a command without a secret and an approval link (3a).
  - PLQ-587: desktop log in to Claude on this computer (4b).
  - PLQ-588: desktop "Set up on your own server (VPS)" installs the server over SSH.
  - PLQ-589: provider login on remote devices through a runner job (4a).
  - PLQ-590: host runner set up at install time and claimed by the first admin (2b).
  - PLQ-591: post-merge verification on a clean VPS and an existing install, desktop and browser
    (D21).
- Extends D48 (claiming the install-time host runner) and D50 (how the setup token reaches the
  form). D60 is unchanged: the server gets no access to its host beyond what any runner gives.
- **Links:** PLQ-581, PLQ-582 to PLQ-591, PLQ-533, PLQ-580, D9, D21, D48, D50, D51, D53, D60;
  `docs/SELF-HOSTING.md`, `docs/RUNNER-VPS.md`, `docs/HIVE5-CORE.md` §10.2.

<a id="d65"></a>
## D65 (2026-12-04) One default for where a person's runs go: the preferred device; a device is chosen only per start

- **Context:** PLQ-596, owner request (2026-12-04): settings repeated across views. The audit
  found eight places that chose "where the agent runs": the channel ("Where the agents work"),
  the DM ("Computer"), the agent page start bar, the task run dialog, a workflow step, an
  automation action, accepting a handoff and Settings → Team (default handoff runner), next to the
  real default in Settings → Devices ("Preferred"). The empty option had three labels, one of them
  ("Default (agent setting)") pointing to an agent setting that D60 removed. The channel picker
  listed other people's devices, which `resolveRunRunner` never uses for the payer (D60 c1), and a
  step or action pinned to the author's device blocked a start by anyone else. The owner accepted
  the recommendation a1 ("według rekomendacji", 2026-12-04, PLQ-597).
- **Decision:**
  - **One default.** The preferred device in Settings → Devices is the only default for where a
    person's runs go (then any of their online devices, D60 d1). No conversation, step or action
    keeps its own device.
  - **A choice per start.** A person may pick one of their own devices for one start: the agent
    page start bar, the task run dialog and accepting a handoff. Settings → Team keeps the
    executor's default for handoffs they accept (their own devices only; it is about the
    executor's runs, not a second default for everything).
  - **Unattended starts.** Workflows and automations keep "Where to run" (D60 b2): it is the only
    device choice for event, schedule and webhook starts.
  - **Removed.** The channel and DM pickers, and the per-step (workflow) and per-action
    (automation) device pickers: a start by hand runs on the starter's (for an automation: the
    owner's) preferred device, an unattended one on "Where to run". Stored values
    (`chat_channel_members.agent_runner`, a step's `config.runner`, an action's `runner`) are
    ignored, never used to run on someone else's device; no data migration is needed because
    nothing reads them. `PUT /api/chat/channels/:id/agent-runner` is removed.
  - **Pickers.** Every per-start picker lists only the viewer's (payer's) own devices. The empty
    option reads "Default: your preferred device" everywhere, with a link to Settings → Devices.
    The transitional server option (D60 h2) stays while that mode is on.
- **Consequences:** someone who pinned a conversation, a step or an action to a device now gets
  their preferred device instead; to run elsewhere they set the preferred device or pick a device
  for one start. The unused column stays until a later cleanup. `docs/ARCHITECTURE.md`
  ("Runner per run") and `docs/PLAN.md` §4a describe the rule.
- Amends D60 ("Runner choice (d1, d3)": "the run's choice" is a per-start choice or "Where to
  run", never a conversation's, step's or action's setting). D9 and D60 c1 are unchanged.
- **Links:** PLQ-596, PLQ-597, D9, D60.

<a id="d66"></a>
## D66 (2026-12-04) Run content belongs to its participants; work is split by project, knowledge stays shared

- **Context:** PLQ-604, owner request (2026-12-04): everyone in the org could read the history of
  agent work, but only the people who asked for it should, and work should be split by project
  while knowledge stays common. The audit (`origin/main` cd72bc36) found one read rule
  (`agents/access.ts`) that let anyone who reads a channel, and every org member for task,
  workflow and automation runs (`isOrgLevelRun`), read prompt, transcript, tools and result; admins
  read everything outside DMs (D11). Outside that rule: `agent.run.finished` with the result went
  to the whole org for every non-DM run, the agent status line went to the whole org (DM runs
  too), the workflow run page with step outputs was open to every member, the Dashboard showed
  result snippets of other people's runs, and an agent memory written in a DM became a team
  memory. A run kept its project only in its JSON context: no column, no filter, and an agent in
  a run of project A could read and change tasks of project B. The owner accepted the
  recommendation a2, b1, c1, d1, e2, f1, g1, h1 ("według rekomendacji", 2026-12-04, PLQ-604).
- **Decision:**
  - **Participants read run content (a2).** The content of a run (prompt, transcript, events,
    tool calls and output, result, diffs and review versions, plans, decisions, live stream and
    activity) is readable only by its participants: the person who started or triggered it (the
    acting user, who is the payer under D9 for every human start), the executor of an accepted
    handoff, the members of a DM / group DM for a DM run (D11, D14, unchanged), and people the run
    is explicitly shared with ("Share" with a person or a channel). The agent's owner sees usage
    and cost of the agent's runs, the content only when shared.
  - **Channel replies (b1).** The agent's message in a channel stays a channel message for
    everyone who reads the channel. Its transcript, tools and diff stay with the participants;
    others see the work block as "Worked 12 s" without steps.
  - **Workflows, tasks, automations (c1).** A project's lists show that a run exists and its
    status. A workflow run page (step outputs, artifacts) and its live topic are for its
    participants: the starter, the workflow author, the people with a gate role on that run (D17)
    and the step executors; a step's transcript follows the run rule above (payer and executor).
    A task keeps its comments as today; the transcript of a task run is for its requester. An
    automation's runs are for the automation owner.
  - **Admins see usage, never content (d1).** Admins see usage, cost, status and error of every
    run, never its content, for every kind of run, not only DMs. There is no admin override and
    no "org-level run". An audited emergency view (d3) is not part of this decision.
  - **Nothing outside the rule.** Every way run content leaves the server follows the same rule:
    `agent.run.finished` and the agent status line go only to participants, the Dashboard and chat
    summaries show no result of someone else's run, and the automation trigger "agent run
    finished" fires for an automation owner only on runs that owner may read.
  - **Work split by project (e2).** A run has a project (`agent_runs.project_id`). Every list of
    runs, tasks, workflows, workflow runs, automations and the Inbox follows the current project,
    with "All projects" and a "No project" bucket. In a project run the agent's task tools work
    only in that project, and it writes only in the run's own conversation and in channels of
    that project or without a project. People still see every project: there is no project
    membership (e3 is not taken).
  - **Knowledge stays shared (f1).** Knowledge documents, rules and the code index stay org-wide.
    An agent memory stays shared with the team (D10) but records its project and source run, and
    recall ranks the current project higher (no hard filter). A memory about the agent written in
    a DM / group DM is not shared directly: it waits for the requester to confirm "Save for the
    team" (or keep it personal).
  - **Existing runs (g1).** The rule applies at once to every run, old ones included. A migration
    fills in the run's project from its context, channel, task or workflow run; no run content
    changes.
- **Consequences:** admins lose the content of channel, task, workflow and automation runs they
  did not take part in, and channel members no longer see an agent's steps; sharing a run is the
  way to show it. Automations triggered by "agent run finished" fire less often. The project
  boundary in agent tools can stop flows that join projects; such a flow runs without a project
  or in each project. D28 reviews follow the run rule ("anyone who may read every run of the
  review"). D9, D14 and D36 are unchanged. Delivered in parts, each its own PR; until a part
  lands, the docs describe today's behaviour as current and the part as planned:
  - PLQ-606: this entry and the docs.
  - PLQ-607: the participant rule on the server (without sharing), admins usage only,
    `agent.run.finished`, status line, Dashboard and chat summaries, automation trigger, the
    "Private: you see usage and cost" state in the web.
  - PLQ-608: workflow run list per project, run page and live topic for participants.
  - PLQ-609: `agent_runs.project_id` (migration 284) with backfill and the project filter on
    every list.
  - PLQ-610: memories with project and source run, the DM confirmation (migration 708).
  - Later PRs: sharing a run (migration 285) and the project boundary in agent tools.
  - Post-merge verification together with PLQ-605 (D21).
- Supersedes in part D11 (admins see usage and cost of every run, not only of DM runs; "Channel
  and org-level runs stay readable for admins" no longer holds). Amends D10 (a memory from a DM
  needs the requester's confirmation before it is shared with the team).
- **Links:** PLQ-604, PLQ-606 to PLQ-610, D9, D10, D11, D14, D17, D21, D28, D36;
  `docs/ARCHITECTURE.md` "Who reads a run", `apps/server/src/modules/agents/README.md`,
  `apps/server/src/modules/workflows/README.md`.
- Superseded in part by D132 (Workflows has no page-level project switch).

<a id="d67"></a>
## D67 (2026-12-04) Continue a finished run: a new linked run, the caller pays; "End by itself" or "Wait for me"

- **Context:** PLQ-605, owner request (2026-12-04): when an agent finishes, its session is gone
  and there is no way to add something more; there should be a way to continue a run and a
  choice whether it ends by itself. Today one run is one turn: Hive5 Core closes the session at
  `run.done`, the run page only takes a correction while the run works, and outside DMs there is
  no "add one more thing". The owner accepted the recommendation ("według rekomendacji",
  2026-12-04): a1, b1, c1, d1, e1, f1, g1.
- **Decision:**
  - **A continuation is a new run (a1)** linked to its source (`context.continuation`): the same
    device, folder and provider session when they still exist, labelled "Continuation of run …";
    otherwise a new run with the context (instruction, result, changed files), marked "new
    session". Cost and result review count as for any run.
  - **Ends by itself by default (b1).** "Add an instruction" works as long as the session exists.
    A "Wait for me" switch at the start (agent page, task) plus the person's own default in
    Settings; DMs have no setting; workflows and starts without a person always end by
    themselves.
  - **How long the session and folder stay (c1):** a 24 h window (1 h / 24 h / 7 days to choose);
    "End" cleans up at once. Before a temporary worktree is removed its changes go to a hidden ref
    `refs/hive/runs/<runId>`. DM sessions (PLQ-595) are removed after the window, not at once.
  - **Who continues and who pays (d1):** only the source run's payer resumes the same session (on
    their device and account, D9, D60 c1). Anyone else who may read the run gets a new run with
    the context on their own devices and limit; the source's device is never carried to another
    person. Only people in the app: not agents, not personal API tokens.
  - **UI (e1):** the run page gets "Add an instruction" after the end, saying "same session (until
    18:40)" or "new session with context"; with "Wait for me" also "End". A channel's agent work
    block gets "Add an instruction"; a task links to the run page; a workflow moves on and a
    continued step runs outside the workflow. Inbox and the Notice Island only for "Wait for me".
  - **Result review (f1):** on a run with an open review, "Add an instruction" is "Revise" (D28).
    "End" never accepts anything.
  - **Offline device (g1):** a continuation waits as in D60 (chat: 30 min), then is blocked with
    "Hand off…" and the option to start fresh on another of the person's devices.
- **Delivered in parts:** PLQ-612 (this entry and `POST /api/agents/runs/:id/continue`,
  capability `run-continue`; whoever may read the run may continue it, so the readers follow D66
  once PLQ-607 lands), PLQ-611 (Hive5 Core: a parallel run's changes are kept on the c1 ref), the
  "Add an instruction" UI, "End by itself / Wait for me" with the window and `run.release`,
  PLQ-595 matched to the window, and a post-merge verification together with PLQ-604 (D21). Until a part lands the docs describe
  today's behaviour as current.
- **Consequences:** a continued run is a separate run with its own cost, status and review
  version, so lists and usage need no new shape. A session resumed after the provider cache
  expired costs more; a provider that dropped the session (Claude: about 30 days) gives a new
  session with context. Worktrees kept during the window use disk.
- Extends D28 (Revise) and D57 (continuations through `followUpContext`); D9 and D60 c1 are
  unchanged; who may read (and so continue) a run is D11 as amended by D66.
- **Links:** PLQ-605, PLQ-611, PLQ-612, D9, D11, D28, D57, D60, D66.

<a id="d68"></a>
## D68 (2026-12-04) Desktop developer tool density and type: system UI font, Nunito only for brand moments, a theme-following sidebar, flat surfaces with alpha strokes, colours unchanged

- **Context:** the owner, 2026-12-04 (chat, no Linear issue: the workspace hit its issue limit):
  move the web and desktop UI toward the look of a dense desktop developer tool and a calm AI chat
  app: denser, calmer, closer to a native tool. Reference values were measured on such tools.
  Delivered in five PRs; the first one
  changes only the shared design layer (tokens and `ui/*` defaults).
- **Decision:**
  - **Density.** Developer-tool density on desktop: with a mouse (`pointer: fine`) the control heights are
    24 / 28 / 32 px (sm / md default / lg), menu rows 32 px. On touch screens (`pointer: coarse`)
    nothing tappable is under 40 px: sm and md are 40, lg 48. The chat composer and the command
    palette stay big input boxes (`--control-field`, 44 px, 48 on touch). Supersedes the 32 / 40 / 48
    values of W4 in `docs/DESIGN.md` and `AGENTS.md` §7 (the three-height rule itself stays).
  - **Type.** UI text uses the system face (`-apple-system`, SF Pro, Segoe UI Variable, system-ui);
    Inter is dropped. Nunito (`font-display`) stays only for brand moments: the splash, login and
    first run, empty states, mascot moments. The scale: 11 / 14 meta (`text-xs`), 13 / 18 UI body
    (`text-sm`, the page default), 15 / 22 reading text (`text-base`), then 17, 19, 22, 26; chat
    message text stays 15 px. Headings are the UI face, semibold.
  - **The sidebar follows the theme.** Light sidebar in light mode (one step darker than the
    page), dark in dark mode, no border between it and the content. The Notice Island stays a dark
    pill in both themes.
  - **Surfaces.** Resting cards and lists are flat (no shadow); strokes and hover / selected
    backgrounds are the ink colour at a low alpha (`color-mix`), so they stay warm. Floating layers
    (menus, popovers, dialogs) keep a soft shadow. Radii: 6 / 8 / 12 for md / lg / xl, menus 16.
  - **Motion.** Durations 50 / 100 / 150 / 200 / 300 / 500 ms and the curves `ease-sharp`,
    `ease-drawer`, `ease-heavy`; enter 200 ms, exit 150 ms, layout 200 ms, drawers 500 ms; a pressed
    button scales to 0.98; reduced motion is respected.
  - **Colours are unchanged:** the palette, honey accent and warm neutrals stay as they are; only
    the light sidebar gets its own neutral, derived from the existing ink and page colours.
- **Consequences:** the rules are in `docs/DESIGN.md` ("Type", "Surfaces and strokes", "Three
  control heights", "Motion") and `AGENTS.md` §7. Existing Tailwind classes shift with the tokens,
  so the whole app gets denser at once. The later PRs of this series: the shell and page header;
  lists with pill filters and tabs, which also settles the "pills are non-clickable" rule of
  `docs/DESIGN.md` (clickable filters may become pills); the chat; the agent sidebar with mascots.
- **Links:** D15 (W3 / W4 design rules), D59, D61.
- Superseded in part by D113 (type: Inter and JetBrains Mono, no Nunito; colour: the v2 cool neutrals with honey; touch targets 44 px).

<a id="d69"></a>
## D69 (2026-12-04) Section tabs and filter choices are pills; row-shaped data is a grouped list; a section's header keeps one width on every tab

- **Context:** the owner, 2026-12-04 (chat, no Linear issue: the workspace hit its issue limit),
  PR 3 of the five D68 PRs moving the UI toward the reference look (its list and settings
  screens). The underline tabs of D59, the 24 px search row and one card per
  item made list screens busy and unlike the reference; the page title also jumped sideways when a
  section's tabs had different content widths (Agents, Knowledge). In dark mode the sidebar and the
  content plane were nearly the same tone.
- **Decision:**
  - **Section tabs are pills.** `NavTabs` (D59) draws each tab as a pill: 28 px (40 on touch), fully
    rounded, 13 px label, a hairline; the active tab has the `selected` fill, the primary text and
    the stronger stroke. Counters stay quiet inside the pill (the Inbox badge of D62 included). The
    behaviour is unchanged: links per tab, `role="tablist"`, roving focus, the URL holds the state.
    The pill `Tabs` uses the same pill, so the app has one pill style. Supersedes the "pills are for
    non-clickable labels" rule of `docs/DESIGN.md`: pills are section tabs and filter choices; static
    labels stay chips with an icon (D15).
  - **One-height filter row.** The `SectionToolbar` search field is 28 px (40 on touch) with a faint
    fill; selects, filter pills and actions in the row use the same default height.
  - **Grouped lists for row-shaped data.** Lists of rows (workflow definitions and runs,
    automations, documents, files, installed items, inbox items, devices, tokens, members, people)
    are one `ListGroup` (radius 12, the ink at ~3 % as a fill, hairlines between rows, no shadow)
    of `ListRow`s (a 32 px leading tile, title, muted second line, trailing meta; actions shown on
    hover / focus with a mouse, always on touch; the whole row is the link). Card grids stay where
    the picture is the point (the Agents overview with its mascots, the Marketplace browse tiles),
    restyled flat (faint stroke, radius 12, no shadow). Empty lists show one sentence and one button
    in the same faint well; Nunito only for big first-run empties (D68).
  - **One header width per section.** The page header and the tab row keep the section's width on
    every tab (its widest); a tab with narrower content left-aligns that column under the title.
  - **Dark chrome.** The dark sidebar / chrome is one clear step darker than the content (OKLCH L
    ~0.12 against ~0.16), warm hue kept, its text AA. Colours otherwise unchanged (D68).
- **Consequences:** the rules are in `docs/DESIGN.md` ("Page header", "Tabs and filters are
  pills", "The search and filter row of a list view", "Grouped lists for row-shaped data", "Empty
  states"). The underline variant stays only for in-page `Tabs`. Remaining D68 PRs: the chat; the
  agent sidebar with mascot tiles.
- **Links:** D15, D59, D62, D68.

<a id="d70"></a>
## D70 (2026-12-04) The conversation looks like a calm AI chat app: bubbles by default, neutral fills, a header pill, one composer field

- **Context:** the owner, 2026-12-04 (chat, no Linear issue: the workspace hit its issue limit):
  PR 4 of the D68 series moves the conversation pane (DMs with people and agents, channels) toward
  a calm AI chat app, where people chat with AI "Bots": bubbles in a centred column, a minimal header, one
  rounded composer field, a shimmering "Working…" line. `docs/DESIGN.md` ("Chat appearance") had the
  flat rows as the default look and honey bubbles for my own messages.
- **Decision:**
  - **Bubbles are the default** chat layout (`CHAT_APPEARANCE_DEFAULTS.layout = 'bubbles'`); Flat,
    text size, density and wallpaper stay per person (Settings → Appearance) and keep working.
    A person who saved the appearance before keeps what is stored.
  - **Bubble fills are neutral**: everyone else's is the ink at ~6 %, mine a step stronger (~10 %),
    right-aligned. Honey stays for mentions, links, reactions I made and selection, **not** for a
    bubble fill. Radius 18, no stroke, no shadow; on a wallpaper the bubbles are opaque paper.
  - The conversation sits in a **centred readable column** (~736 px) on the flat content plane;
    the header is a **centred pill** (avatar or #, name, small muted status; it opens the details,
    D61) with quiet 28 px icon buttons on the right, no bar and no border.
  - The **composer** is one rounded field (radius 20, faint stroke, a step lighter than the plane)
    with "+" on the left (the attach menu, which now also lists the keyboard keys) and a round send
    button that turns honey once there is something to send. The always-visible hint line under it
    is gone; the keys themselves are unchanged.
  - A reply being written shows a **shimmering status word** ("Working…", "Drafting…"; plain text
    under reduced motion) and the agent's bee moves while it streams: it is the agent in focus.
- **Consequences:** the rules are in `docs/DESIGN.md` ("Chat appearance"). Supersedes the "my bubbles
  are honey (`accent-soft`)" line of that section and the flat default of PLQ-478 (W5). Agent work
  blocks in the transcript are quiet cards (faint stroke, radius 12, 13 px). The "Plan first"
  header toggle is an icon (its state in the tooltip and a honey tint); the autonomy chip keeps its
  label, since the level must stay visible.
- **Links:** D68, D61, D15.
- Superseded by D72 in part: a stored Flat layout saved before D72 moves to Bubbles once.

<a id="d71"></a>
## D71 (2026-12-04) Pinned agents on top of the chat sidebar, conversation rows with a preview, quiet counters and sentence-case headings

- **Context:** the owner, 2026-12-04 (chat, no Linear issue: the workspace hit its issue limit),
  PR 5 of the D68 series: the chat sidebar like a chat app's (pinned Bots as large mascot tiles, then a
  messages-app list of conversations). Hive5 agents already have plush bees. There was no way to pin
  or favourite an agent, the channel list carried no message text, sidebar headings were uppercase and
  every unread count in the chat list was a solid honey pill.
- **Decision:**
  - **Pinned agents.** A person pins agents to the top of the chat sidebar ("Pin to sidebar" /
    "Unpin from sidebar" in the tile's and the DM row's "…", the agent card's "…" and on the agent
    page). Stored per person and org in `UserSettings.pinnedAgents` (org id → agent ids, at most 9,
    in pin order), validated on `PATCH /api/me/settings`; no new table. Pins are personal: nobody
    else sees them and they grant nothing.
  - **Tiles.** Three per row, the still mascot at 56 px, the name under it, a dot while the agent
    works or waits, a quiet unread counter (honey for mentions); a click opens the DM. With nothing
    pinned the grid shows the agents of my most recent agent DMs (up to 6); without any, no grid.
  - **Last-message preview.** `GET /api/chat/channels` returns `lastMessage` per conversation: the
    newest top-level message (a thread reply only when also sent to the channel) of a person or
    agent, cut to one plain line of at most 120 characters on the server, in one query for the list.
    The list has only conversations I am a member of, so it carries nothing I could not open (D11:
    DM text reaches only DM members). Live updates follow `chat.message.*` events.
  - **Rows.** Unread and Messages are two-line rows (face, name, compact time, a muted preview with
    "You: …" for mine, the counter); channels in categories stay compact one-line rows.
  - **Headings** in the sidebar are sentence case and muted, never uppercase.
  - **Counters** in the sidebar are the quiet counter; solid honey only for @mentions. Amber stays
    "waiting for a person" (D15).
- **Consequences:** the rules are in `docs/DESIGN.md` ("Sidebar: pinned agents, conversation rows,
  headings, counters"). `markdownToPlain` moved to `@hive/contracts` (one copy for the server's
  preview and the web). `Avatar` has a `tile` size (56 px). An agent with no avatar at all (no image,
  no emoji, no catalog art) gets one of six default plush bees (`/mascots/default-<n>.webp`, picked
  from its slug, so always the same one) instead of initials; uploaded avatars, chosen emoji and the
  catalog mascots are unchanged.
- **Links:** D11, D15, D59, D68, D69, D70.
- Superseded in part by D113 (the pinned-agent tile grid; agents are the geometric bee).
- Superseded in part by D138 (pins order the Agents section, they no longer replace the recent agents).

<a id="d72"></a>
## D72 (2026-12-05) A chat layout saved as Flat before the appearance had a version moves to Bubbles once

- **Context:** the owner, 2026-12-05 (chat, no Linear issue: the workspace hit its issue limit).
  D70 made bubbles the default but kept what was stored, and many people still see the flat layout.
  The appearance is stored per person in `UserSettings.chatAppearance` on the server (no
  localStorage copy), and until now the client saved **every field** on any change. So a stored
  `layout: 'flat'` is usually only the old W5 default written along with a text size, density or
  wallpaper change; the store cannot tell it apart from a deliberate choice.
- **Decision:**
  - The stored appearance carries a schema **version** (`CHAT_APPEARANCE_VERSION = 2`); the client
    writes it with every save from now on.
  - Core migration 031 moves every stored appearance **without a version** whose layout is `flat`
    to `bubbles` and stamps `version: 2`; its text size, density and wallpaper stay. Bubbles, other
    values and people without a stored appearance are untouched. It runs once (the migration
    runner) and is idempotent (a second run finds no unversioned `flat`).
  - After it, a person who picks Flat again keeps Flat: that save carries the version and nothing
    rewrites it. The server does not rewrite settings writes, so an older desktop build that sends
    no version saves what it shows (the migrated bubbles, or a Flat the person clicked).
- **Consequences:** a person who really preferred Flat before D72 sees bubbles once and switches
  back in Settings → Appearance. `chatAppearanceOf()` ignores the version; `StoredChatAppearance`
  is the stored shape.
- **Links:** D70, W5 (PLQ-478).

<a id="d73"></a>
## D73 (2026-12-05) The landing page follows the app's design language

- **Context:** the owner, 2026-12-05 (chat, no Linear issue: the workspace hit its issue limit). The
  web app was redesigned in the calm desktop-tool style (D68-D71), but the landing page
  (`apps/landing`) predated it: its own fonts (Bricolage Grotesque, Instrument Sans, JetBrains Mono),
  a cold blue-grey palette, its own spacing, and text with poor contrast over the hero video (the
  trust line and the download note sat on the glowing hive at about 1.5-3:1).
- **Decision:**
  - The landing page uses the **app's design language**, dark only (D47 stays): the app's dark
    tokens (planes, surfaces, text levels, hairlines mixed from the text colour, honey accent and
    felt primary button, radii, control heights, durations and curves) are **mirrored as CSS
    variables** in `src/page.html` (copied values, the app CSS is not imported). Buttons, pill nav,
    the language switch (pill Tabs), chips, quiet cards and grouped lists look like the app's;
    resting surfaces are flat, no decorative gradients or glows; only the app window and the hero
    download panel float.
  - **Type as in D68:** the system UI face for text, Nunito for brand moments (hero headline,
    section titles, the wordmark), the app's mono stack for commands. Nunito is the app's own file,
    self-hosted, loaded after the hero poster (LCP) with a metric-matched fallback, no third-party
    request.
  - **Contrast:** all text meets WCAG AA (4.5:1, 3:1 for large text) on the pixels actually behind
    it, including over the hero poster and the frames of the loop: a soft scrim behind the hero copy,
    the downloads in a panel, the trust line as pills.
  - The content, copy, both languages, URLs, SEO, the hero loop, the art (plush bees, pentagon,
    the honey drip) and the download / install flow stay as they are.
- **Consequences:** Bricolage Grotesque, Instrument Sans and JetBrains Mono (and their OFL files)
  are gone from `apps/landing/public/fonts`; Nunito 3.602 (OFL) replaces them, so a page loads one
  font file instead of three (two instead of six on `/pl/`). The link preview card (`og/card.html`,
  `public/img/og.jpg`) uses Nunito. A change of the app's dark palette or density is copied to the
  landing page by hand (`apps/landing/README.md`, "Design").
- **Links:** D47, D49, D68, D69, D70, D71.
- Superseded in part by D131 (type and tokens: the v2 design system, Inter and JetBrains Mono).

<a id="d74"></a>
## D74 (2026-12-05) Members install from the Marketplace and create their own items

- **Context:** the owner, 2026-12-05 (chat, no Linear issue: the workspace hit its issue limit):
  "everyone should be able to install from the Marketplace and create their own, not only the
  administrator." Until now installing, updating, turning on / off and uninstalling were admin
  routes (`requireOrgRole('admin')`), a member creating a channel from a template that was not
  installed got "ask an admin", and the web hid Install and Update from members. Creating items
  ("Mine") was already open to members. The org has three roles (`member`, `admin`, `owner`); there
  are no guests. Every installation already stores who made it (`installations.installed_by`,
  migration 300), and an installed agent or automation is owned by that person (so its runs are
  paid by them, D9).
- **Decision:**
  - **Members install and update** agents, skills, rules, workflows, automations, channel templates
    and apps, also an installation someone else made, and creating a channel from a template that is
    not installed installs it for them. Installs and updates are audited exactly like an admin's
    (`marketplace.install` / `marketplace.update`, actor = the person).
  - **Members create their own items** (unchanged); only the author or an admin edits, publishes or
    deletes an org item (unchanged).
  - **Stays with the installer or an admin:** turning an installation on or off and uninstalling it.
    They change what other people already use, so a member who did not install it cannot do it.
  - **Stays admin only:**
    - **AI providers** (install and update, directly or pulled in as a dependency): a provider decides
      which AI vendor the organization's work may be sent to, an org-wide policy choice.
    - **App and provider settings** (reading them, changing them, the connection test): they hold the
      organization's credentials (API tokens, webhook secrets), stored once per org, not per
      installer, so even the member who installed the app does not see or set them. The item page
      tells a member that an admin enters the credentials in Settings → Integrations.
    - **Uninstalling past dependents** (`force`): it breaks other installed items, maybe other people's.
    - **Catalog status and reload**: server-wide state.
  - Settings of the other kinds (an automation's project and channel pickers) belong to the installer
    or an admin; a non-admin picks only channels they can read.
  - The rules live in one place, `@hive/contracts` `marketplace-permissions.ts`; the server routes
    and the web controls use the same functions.
- **Consequences:** no migration (`installed_by` exists). Every member sees the "updates available"
  nav badge. An installation whose installer left the org (`installed_by` null) is managed by admins
  only. Internal callers of the marketplace service (provider setup, Settings → Integrations) keep
  their own admin guards.
- **Links:** D9, D42.
- Extended by D86 (Tailscale is installed from the Marketplace by an admin only).
- Narrowed by D153 (updates: the installer or an admin; organization guidelines: admins only).

<a id="d75"></a>
## D75 (2026-12-05) The conversation header has a Members button; DMs have no details dialog

- **Context:** the owner, 2026-12-05 (chat, no Linear issue: the workspace hit its issue limit). The
  header's "…" opened "Conversation details" with Notifications (All messages), Members (2),
  Conversation tabs and Conversation appearance (a summary with a link to Settings → Appearance).
  The owner wants Members as a button in the header next to the bell and Search, and the rest of
  that dialog gone, because each part is already reachable elsewhere.
- **Decision:**
  - The header has a **Members** button (users icon and the member count, tooltip "Members", a
    quiet 28 px button like the bell and Search) for channels and group DMs. It opens the Members
    dialog: the list, adding and removing in a channel (as before), a read-only list with the D14
    and D11 notes in a group DM. A 1:1 DM has no Members button: nobody can be added to a DM (D14).
  - **DMs have no details dialog.** Notifications are the bell (and Settings → Notifications),
    members the Members button, tabs the tab bar with its "⋯", an imported conversation the bar
    above the composer, the reply style Settings → Overview and profile, the appearance Settings →
    Appearance. "Hand off…" (DM with an agent) and "Leave the conversation" (group DM, confirmed)
    are in the header's "…". The name in the pill opens a 1:1 DM's profile and a group DM's members.
  - **"Channel details" stays** for what lives only there (the channel's settings, replies without
    an @mention, the `channel.options` slot with the autonomy level, leave and archive) but no
    longer repeats notifications, members or the appearance.
  - On phones Members moves into the "…" with Search, so the header does not overflow; a "…" with
    nothing in it is not shown.
- **Consequences:** `panel/DmOptions.tsx` is gone; `panel/ConversationMembers.tsx` and
  `panel/LeaveConversation.tsx` are new. Supersedes the "Conversation details" part of D61 and the
  "Conversation appearance in the details dialog" line of D70's design rules (`docs/DESIGN.md`,
  "Chat appearance").
- **Links:** D11, D14, D61, D70.
- Superseded in part by D123 (Members stays in the header on phones; "Hand off…" is in the "…").

<a id="d76"></a>
## D76 (2026-12-05) First-run onboarding; every user ends it with a project

- **Context:** the owner, 2026-12-05 (chat, no Linear issue: the workspace hit its issue limit):
  "Design and add an onboarding at first launch; during it the user must e.g. add a project, so the
  'no project only' problem goes away." PR #309 made the agent page follow the top bar project and its
  Work history lost the "No project only" view (PLQ-609 had added "No project" buckets because a
  person could work without any project). A new person landed on the Dashboard with only the "First
  steps" bar (U7) and often no project at all, so every list (D66 e2) started in "All projects" and new
  runs had no project. The first-run server choice (D50, D64) happens before sign-in and is not
  part of this.
- **Decision:**
  - **A full-screen, stepped onboarding right after a person's first sign-in** (web and desktop, phone
    width too), instead of the shell: Welcome (name and language), **Project**, Device, AI account,
    First agents, Invite the team, Done. A progress bar, Back, "Skip for now" on the optional steps,
    "Finish later" once the project is set, keyboard first (Enter continues, the radio list moves with
    the arrow keys, focus goes to each step's heading), English and Polish. The plush bee and Nunito
    mark it as a brand moment (D68, D71).
  - **The project step is the only requirement and cannot be skipped.** In an org without projects
    the person creates one (a name; admins may add a GitHub owner/name or git URL as its repository);
    in an org with projects they pick one (or create their own). It becomes their current project
    (`currentProjectId`, the top bar).
  - **Every member may create a project** (`POST /api/projects` is open to members, without a
    repository or other settings; adding repositories, editing and archiving stay with admins). So a
    member invited into an org with no project can still finish the step, and the top bar's "New
    project" is there for every member.
  - **Steps adapt to role and state.** Steps that are already done are left out: the project step when
    my current project is set, the device when I have a device of my own, the AI account when my
    Claude account is connected, First agents when the org has agents, Invite the team when the org
    has other people or pending invites. Invite the team is for admins and owners only. The AI step for
    a member is left out while Claude is not installed in the org (an admin can install it in the
    step). A step whose module is missing is left out. The device comes before the AI account, because
    the Claude login lives on the device that runs the agents (D60). The plan is fixed when the flow
    opens, so the progress never jumps.
  - Module steps come through slots (`onboarding.device` from runners: "Use this computer" in the
    desktop app, else the desktop download and "Add server (VPS)"; `onboarding.ai` from agents: the
    same provider section as Settings → AI accounts; `onboarding.agents` from the marketplace: pick 1 to
    3 agent templates, installed for the org, D74). The app shell owns the frame, Welcome, Project,
    Team and Done.
  - **State per person, on the server:** `UserSettings.onboardingFlow = { version, completedAt?,
    skipped?, existing?, reopenedAt? }` (`@hive/contracts` `onboarding-flow.ts`; the settings route
    refuses a malformed value). The flow shows while `completedAt` is missing. Done writes
    `completedAt` and the skipped steps. "Run the setup again" (Settings → Your account, and the
    Dashboard's "First steps" bar) replaces the state with `{ version, reopenedAt }`, so the flow shows
    once more (steps already done are left out again).
  - **Existing accounts never see it:** core migration 035 marks every account that exists when it
    runs (`existing: true`, `completedAt`), with or without a settings row. Only accounts created after
    the upgrade get the flow. (Marking all existing accounts rather than "has a current project or
    activity" keeps the rule simple and testable; an existing person without a project still gets the
    project step through the next rule.)
  - **"No project" is an edge case with the same step.** When a person has finished the flow but their
    org has no active project left (all archived or deleted), the app shows only the project step
    instead of the shell, until a project exists.
- **Consequences:**
  - The Dashboard's **"First steps" bar (U7) stays**, as the short list of what is left after the
    flow: its steps tick themselves from real state, so what the flow did is already ticked, and it
    keeps "Write to an agent" and "Connect a repository", which the flow does not force. It gains "Run
    the setup again". It is not retired, because the flow's optional steps can be skipped and the bar is
    where they are picked up later.
  - **Work history (#309, PLQ-609):** with a current project guaranteed, the agent page's Work history
    and a new run from the agent page use the top bar project; "All projects" in the top bar still
    shows every run, including runs without a project (older runs, and runs started under "All
    projects"). No "No project only" view comes back: such runs are the leftover case, not a way of
    working. The "No project" buckets of other lists (D66 e2) stay for those runs.
  - `UserSettings.onboarding` (the bar, per org) and `UserSettings.onboardingFlow` (this flow, per
    person) are different keys.
  - `SessionValue.projectsReady` tells the gate that an empty project list really is empty.
  - Not covered: the desktop "Use this computer" pairing was not exercised in the packaged app for
    this change; it is the same dialog as Settings → Devices.
- **Links:** D9, D36, D50, D60, D64, D66, D68, D71, D74; PR #309; `docs/DESIGN.md` "First-run onboarding".

<a id="d77"></a>
## D77 (2026-12-05) "What's new" after an update: release notes in the repo, one app version, shown once per person per version

- **Context:** the owner, 2026-12-05 (chat, no Linear issue: the workspace hit its issue limit): "I
  want a 'What's new' screen after an update." Nothing told people what changed after a desktop
  update or a server deploy. The desktop app had its own version (`apps/desktop/package.json`,
  `tauri.conf.json`, `Cargo.toml`, 0.2.0, tied to the release tag), the web bundle none it could
  read (`apps/web/package.json` said 0.1.0).
- **Decision:**
  - **One app version.** The desktop package's version is the version of the app; the web build
    injects it as `__APP_VERSION__` (`apps/web/vite.config.ts`), so the desktop app and the web
    bundle the server serves say the same number. `apps/web/package.json` carries it too (now
    0.2.0); a unit test and the release gate (`.github/workflows/release.yml`) fail when the
    numbers disagree. The server keeps its own package version.
  - **Release notes are data in the repo:** `apps/web/src/app/whats-new/releases.ts` (version, date,
    title, summary, 3 to 5 highlights with an icon, an optional image and link, the smaller changes
    under "See all changes"), the text in English and Polish in `releases.messages.ts` through the
    i18n catalogs (D42), so the catalog parity test covers it.
  - **When it shows:** after sign-in, once per person per version, when the running version is newer
    than `UserSettings.lastSeenRelease`. It lists every release newer than the last seen one and not
    newer than the running app: the newest open, older skipped ones folded under "N earlier
    updates". A version without an entry shows nothing new (a later entry still shows). Closing the
    dialog in any way ("Got it", Esc, the close button, opening a highlight's link or "All updates")
    stores the running version. Opening `/whats-new` directly counts as seen.
  - **Not on a first run.** A person without `lastSeenRelease` is new: the client stores the running
    version and shows nothing, so first-run onboarding (a parallel change) is the only greeting.
    Core migration 034 gives everyone who signed in before this change `lastSeenRelease: "0.1.0"`,
    so existing people see the 0.2.0 notes once; people who never signed in stay new.
  - **The server** validates `lastSeenRelease` as a semver on `PATCH /api/me/settings` and only
    moves it forward (an older build or a stale tab cannot bring the notes back; null does not
    clear it). Semver comparison is in `@hive/contracts` (`release.ts`), shared by both sides.
  - **Look (D68-D71):** a centred dialog (a sheet on phones): the plush news bee
    (`/mascots/team-digest.webp`) on the faint fill with a "Version, date" chip as the brand moment,
    the title in Nunito, highlight rows with a quiet icon tile, one primary "Got it" and "All
    updates" on the left of the footer. Always reachable: Support → Help ("What's new"), ⌘K "What's
    new" and the page `/whats-new`, which lists every release up to the running version.
  - **Desktop updates:** the updater installs and relaunches the app (D23); the new bundle carries
    the new version, so the dialog shows on that start with no extra code. No server or R2
    publishing of the notes.
- **Consequences:** **every release adds an entry** to `releases.ts` and its text in both languages
  before the tag is pushed (`docs/GUIDE.md`, "Releases from GitHub Actions"), and bumps
  `apps/web/package.json` with the desktop version. `Dialog` takes an optional `media` (a full-width
  band above the header). The first-run onboarding change adds its own settings field; the two
  meet only in `UserSettings` and in the "not on a first run" rule above.
- **Links:** D23, D42, D68, D69, D70, D71.
- Superseded in part by D90 (the app version is reset to 0.1.0; the 0.2.0 notes became the 0.1.0 entry).

<a id="d78"></a>
## D78 (2026-12-06) Channel settings hold only the settings; list pages share one centred width; onboarding actions always in the footer

- **Context:** the owner, 2026-12-06 (chat, no Linear issue): in the desktop app the onboarding's
  logo sat under the macOS traffic lights; the onboarding's main button was sometimes at the bottom
  ("Get started") and sometimes under the text ("Go to the Dashboard"); Agents, Workflows and
  Automations are a centred column with margins while Tasks, Knowledge and Files ran edge to edge;
  the channel's "…" → details dialog repeated things that live elsewhere ("I want only Channel
  settings there; no autonomy level, it is already on top; no chain brake, it is in Settings; remove
  the default board and replies without an @mention too").
- **Decision:**
  - **Channel settings.** The header's "…" item and the dialog are called "Channel settings" and
    hold only the channel's settings (name, topic, project, temporary channel; owners and admins)
    plus "Leave" / "Archive" (confirmed). The autonomy level stays the header chip, the chain brake
    Settings → Agents. The channel's "Replies without an @mention" (the F3 router) and its "Default
    board" (PLQ-459) have **no UI** any more, and the owner does not want them anywhere else either
    (not in Settings: "not needed anywhere"). Their stored values and server behaviour stay as they
    are (the router stays off by default, D18), and a channel that already had them keeps them. The
    `channel.options` web slot is removed. Supersedes the "Channel details stays" bullet of D75.
  - **One width for list pages.** Tasks, Knowledge (every tab, Documents included) and Files use the
    centred `wide` column (max 6xl, `mx-auto`, `px-4 sm:px-6`) like Agents, Workflows and Automations.
    Supersedes D69's "Knowledge `full`" example (`docs/DESIGN.md`, "Page header").
  - **Onboarding.** Every step's actions are in the footer at the bottom, Done's too ("Talk to
    <agent>", "Go to the Dashboard"). The onboarding header has `titlebar-pad`, so on macOS the logo
    starts after the traffic lights.
  - **Small fixes in the same change:** the status bar's computer load tooltip no longer says
    "Refreshed every 5 s". Limits read from a device that are older than 30 minutes no longer say
    "could not refresh" (nothing failed: under D60 a reading arrives only with a run on one of the
    person's devices); they say it updates when an agent runs on a device, and the AI accounts card
    hides "Refresh" for device readings (the server has nothing to re-read). Team → member limits
    show the time of the last reading.
- **Consequences:** `tasks/channel-board.tsx`, `chat/dialogs/RouterSettings.tsx`,
  `ChannelAutonomyOptions` and `ChannelChainBrakeRow` are removed with their tests and strings; the
  server routes for the router and channel boards stay. A real limits refresh would need a device
  RPC (`docs/HIVE5-CORE.md`), not decided here.
- **Links:** D18, D60, D61, D69, D75, D76.

<a id="d79"></a>
## D79 (2026-12-06) Remove the channel router and the channel default board

- **Context:** the owner, 2026-12-06 (chat, no Linear issue), after D78 took both settings out of
  the channel's settings: "I don't think it is needed at all, not in Settings or anywhere", then
  "yes, remove it" for removing them from the server and the database too.
- **Decision:**
  - **No replies without an @mention.** The opt-in channel router (idea F3, D18) is removed: in a
    channel an agent answers only when someone @mentions it (a DM with an agent works as before).
    The router code, `PATCH /channels/:id { agentRouter }`, `GET /channels/:id/router-log`, the
    `channel-router` capability, `ChannelRouterSettings` and the "answers without an @mention,
    because…" note on replies are gone. The quick judge call (`agents.quickJudge`), which the
    workflow draft and review use, stays (its types move to `quick-judge.ts` in contracts).
  - **No channel default board.** PLQ-459's per-channel default board (D36) is removed:
    `/api/tasks/channels/:id/board`, `tasks.getChannelBoard`, the `task.channel_board.updated`
    event and `CreateTaskInput.channelId`. A task from a chat message lands on the board picked in
    the dialog (the person's last board, else the project's default board). The `channel-boards`
    capability is retired (older clients gate the default board UI on it, so they hide it) and the
    new `task-board-choice` says that `boardId` is accepted when creating a task from a message;
    the contract revision stays 1.
- **Data:** migration `126_chat_drop_agent_router.sql` drops `chat_channels.agent_router` and
  `chat_router_decisions` (every channel's router setting and log); `413_tasks_drop_channel_boards.sql`
  drops `task_channel_boards` (every channel's default board). Messages and tasks are kept: old
  routed replies stay as ordinary agent messages, tasks stay on the boards they are on.
- **Consequences:** an older client hides the router and the default board (their capabilities are
  gone) and offers no board choice in "Create a task" against a newer server; `agentRouter` it may
  still send is ignored. Supersedes D18 and the channel default board part of D36.
- **Links:** D18, D36, D78.

<a id="d80"></a>
## D80 (2026-12-06) The Agents section of the sidebar lists the active sessions on my devices, with their worktree

- Superseded in part by D226 (the panel groups sessions by state; the devices are below them).

- **Context:** the owner, 2026-12-06 (chat, no Linear issue): "in the menu, Agents should expand a
  list like Chat does: the active sessions split by connected device, so I see in the menu which
  agents work on my computer and on my other connected devices; it is good to see the worktree
  too". Asked whether that means Hive5 runs, sessions of other tools or both: both. Supersedes the
  part of D59 that lets only Chat and Tasks nest lists in the sidebar.
- **Decision:**
  - While Agents is the active section (and in the phone drawer there), its row has a nested block
    "Working now": one foldable group per device, this computer first (the desktop app's own
    device), then my other online devices and any device a run of mine is on; then "Server" and
    "Waiting for a device" when such runs exist. A group shows the device's name, "offline" when it
    is, and the number of my runs on it; folding is remembered in this browser. An online device
    with nothing running says "Nothing running".
  - A group lists my active runs there (queued, running, waiting for me, waiting for a device): the
    agent's avatar with a state dot, its name, and below it the state (when it is not simply
    working) and the worktree: the folder and the branch (`shop-web · feat/cart`), the repository
    with "temporary worktree" for a device's parallel-run worktree, or the repository alone before
    the device reported its folder. A row opens the run page; hovering shows the full path.
  - "My runs" are the runs I pay for (D9: started by me or handed off to me): under D60 those are
    the ones on my devices. Content visibility is unchanged (D11): a run I may not read shows no
    worktree.
  - Other tools' sessions on the device (Orca, Rex, herdr: only where their experimental feature
    and the device's opt-in are on, D12, D46, D54) follow the device's runs in the same group, with
    the tool, state and working folder, and open their existing preview or live page. Plain shells
    and finished sessions are left out.
- **Data:** migration `289_agents_run_branch.sql` adds `agent_runs.branch` (server runs: the task
  / run worktree's branch; device runs: the branch of the device's `run.snapshot`) and an index of
  active runs by payer. Existing runs keep NULL (no branch shown).
- **Consequences:** `GET /api/agents/runs/active`; `AgentRunDetails.branch` / `repoName`; the web
  slot `agents.device.sessions` (props `{ deviceId }`) and the shared `SidebarDetailLink` row.
  Chat, Tasks and Agents are the sections that nest lists; every other section keeps its tabs (D59).
- **Links:** D9, D11, D12, D46, D54, D59, D60.

<a id="d81"></a>
## D81 (2026-12-07) How many agents run at once on this computer is a setting of the desktop app

- **Context:** the owner, 2026-12-07 (chat, no Linear issue): asked whether one agent can run
  several separate sessions at once (yes: every run is its own session, parallel runs in one
  repository get their own temporary worktree, PLQ-611), learned that a device takes at most 2 runs
  at once (Hive5 Core `runner.json` `maxConcurrentRuns`, editable only by hand) and asked for it to
  be settable in the app's settings.
- **Decision:**
  - Settings → Devices → "This computer" (desktop app, paired) has "Agents at once on this
    computer": 1 to 10 runs, default 2 (a larger value already stored, Core allows up to 64, stays
    listed). It counts every run on the device, whatever agent it belongs to.
  - Saving goes through `runner.configure {maxConcurrentRuns}` and keeps "Share this device" as it
    is. The runner reconnects like after a changed repository path; runs that are going keep going.
  - A run past the limit is still refused by the device as busy (no queue); queueing is not
    decided here.
  - Other devices (a VPS runner) keep their limit in their own `runner.json`; changing it from
    another device's app is not part of this.
- **Consequences:** `runner.status` / `runner.configure` report `maxConcurrentRuns` (the limit in
  force; absent from older daemons, then the app shows the default 2): `docs/HIVE5-CORE.md`,
  the OpenRPC / JSON schemas, `CoreRunnerInfo` in `@hive/contracts`, the Tauri `CoreRunnerInfo`
  and the generated bindings.
- **Links:** D60, PLQ-611.

<a id="d82"></a>
## D82 (2026-12-08) The agent controls live in the composer, like in AI coding tools: "Plan" for one message, the autonomy level, the model

- **Context:** the owner, 2026-12-08 (chat, no Linear issue), with a screenshot of an AI coding
  tool's composer (the field, under it "+", the model and Send, chips such as "Plan New Idea ⇧Tab"): turning
  on plan mode or changing the autonomy level happened elsewhere on the screen (icons in the
  conversation header, and only in channels). The owner confirmed this proposal: "Plan" applies to the
  next message only, autonomy stays my level in this conversation, the model is a read-only label,
  and the controls show only where agents answer. Picking the device and the repository per
  conversation is the next PR.
- **Decision:**
  - In a channel and in a DM with an agent, the composer is the field over a **bar**: "+" (attach
    menu), the agent controls (slot `chat.composer.tools`), Send. A DM between people keeps the plain
    field (D70).
  - **"Plan"** (a chip with ⇧Tab) asks the agents this one message starts to plan first: they
    prepare a plan and wait for approval (PLQ-433). It goes out as `planFirst` on the message
    (stored in its metadata, only a person's message counts) and is off again for the next one. It
    is not a conversation default, so one person's click does not change how agents work for the
    others. ⇧Tab toggles it in the field when the chip is on screen; otherwise ⇧Tab moves the focus
    as usual. The chip is hidden when the server has no plan mode, the person cannot write, or the
    DM's agent's provider cannot plan (Codex).
  - **"Always plan first"** of a channel (the default that was the header icon) moves to the
    channel's settings dialog, through a `channel.options` slot. The agent's own "always plan first"
    stays in its settings. When either is on, the composer's chip shows "Plan" on and fixed, with a
    tooltip that says where it is set; a message cannot switch a default off (as before).
  - The **autonomy chip** moves from the header to the bar, with the same dialog and meaning (my
    level in this conversation; an admin may set it for everyone, PLQ-430). DMs with an agent get it
    too. It keeps its word (Ask / Auto / Full).
  - The **model** of a DM's agent is a read-only label in the bar; it opens the agent, where its
    owner changes it. No model choice per message.
  - The header keeps the channel's document and pinned workflows, notifications, Members, Search
    and "…".
- **Consequences:** supersedes D70's "Plan first header toggle is an icon" and the autonomy chip in
  the header (D70, D78 "the autonomy level stays the header chip"), and D78's removal of the
  `channel.options` slot (it comes back with this one item). `docs/DESIGN.md` ("Chat appearance":
  Header, Composer) and `docs/ARCHITECTURE.md` (slots) say so.
- **Links:** D70, D78, D61, PLQ-433, PLQ-430.
- Partly superseded by D87 (a DM between people gets the same bar).

<a id="d83"></a>
## D83 (2026-12-08) The composer's context row: the project, a repository and one of my devices, per conversation

- **Context:** the owner, 2026-12-08 (chat, no Linear issue): the second part of the D82 proposal,
  confirmed with it ("hive · main · This Mac" above the reference field). Until now a conversation
  had no device or repository of its own: the run went to the payer's preferred device (D65) and
  the repository came from routing (D36); picking either was possible only when starting from the
  agent's page.
- **Decision:**
  - Where agents answer (a channel, a DM with an agent), a quiet row above the composer shows the
    conversation's **project** (a DM: my current project), a **repository** of it ("Automatic" =
    the usual routing, or one of the project's repositories) and a **device** ("Preferred device" =
    Settings → Devices, or one of **my own** devices with online / offline). Other people's devices
    are never offered (I pay for the run, D60 c1).
  - The choice is **mine, per conversation, kept in this browser** (local storage); it is not a
    setting of the conversation for its other members. It goes with every message I send there
    (`runnerTarget`, `repoId` on the message, stored in its metadata as `runWhere`) until I change
    it. A device or repository that is gone (revoked, removed) falls back to automatic.
  - The chat runner passes it only from the **payer's own** message of the turn, never from another
    person's or an agent's message. The agents module checks it as for any start: a device that is
    not the payer's blocks the run (D60 c1), a repository must belong to the organization and the
    run's project (D36). A continued Claude Code tab keeps running where it lives (PLQ-436) and
    shows no row.
- **Consequences:** a third composer slot, `chat.composer.context`; `composerOptions` keeps
  `runnerTarget` / `repoId` across messages (only "Plan" is cleared after sending).
  `docs/DESIGN.md` ("Composer") and `docs/ARCHITECTURE.md` (slots) say so. Changing the model per
  message stays out (D82).
- **Links:** D82, D60, D65, D36, PLQ-436.
- Partly superseded by D87 (no row above the field; the repository and device are chips in the bar).

<a id="d84"></a>
## D84 (2026-12-08) The agent page's "Start a run" field looks like the chat composer

- **Context:** the owner, 2026-12-08 (chat, no Linear issue), after D82 and D83 shipped: "on the
  Agents view there is an input and it does not have the changes from the chat". The agent page
  started a run from a plain text box in a well, with selects (repository, device, level) and
  checkboxes ("Plan first", "Wait for me") under it.
- **Decision:** the agent page's start field uses the same parts as the chat composer: above it the
  where row (the project from the top bar, a repository, my device; the transitional server mode
  also offers "Hive5 server", D60 h2), the rounded field, and a bar under it with "Plan" (⇧Tab;
  fixed on when the agent always plans first), "Wait for me", the level of **this run** as a chip
  with a menu (inherited, Ask, Auto, Full; Full still asks for press-and-hold on "Run"), the model
  and "Run" (Ctrl/⌘+Enter). Here the choices belong to this one run and are not remembered, as
  before. "Decide and report" stays a section under the field.
- **Consequences:** `RunAutonomySelect` is replaced by `RunAutonomyChip`; `WhereRow` and
  `BarToggle` are shared by the chat composer and the agent page. No server change.
- **Links:** D82, D83, D63, D69.
- Partly superseded by D87 (no where row above the field; the chips sit in the bar).

<a id="d85"></a>
## D85 (2026-12-09) Different Claude accounts on one person's devices are normal; limits belong to the account

- **Context:** PLQ-619, owner question (2026-12-09): a person signed in to Hive5 on two computers
  with a different Claude account on each sees the first computer's account in the app. Runs
  already use the login of the device they run on (D60), but the server kept one limits reading
  per person (`provider_limit_snapshots`, `(user_id, provider)`) and merged every pushed reading
  into it, so two subscriptions mixed: a run on computer 2 could be blocked because the account on
  computer 1 was used up, or let through when its own was. The owner accepted the recommendation
  ("tak, zakładaj issue i zacznij", 2026-12-09).
- **Decision:**
  - Different provider accounts on different devices of one person are a normal case, not a
    misconfiguration. The app does not warn about it.
  - Limits belong to the **provider account**: the account the device reports
    (`device.providers`, its email, case ignored), the device itself when it reports none, the
    server's own login in the transitional mode (D60 h2). Two devices on the same account share
    one reading.
  - Every check made for a run (the exhausted limit before a start, a plan or a resume; the 95 %
    pause) reads the account of the device the run runs on: the freshest of that account's reading
    and readings whose account is unknown (stored before this decision, or without a known runner).
    A reading known to belong to another account is never used for it.
  - No silent fallback to another account or device when one account is used up (D9): "Hand off..."
    or another device chosen by the person. D9 is unchanged: the same person pays, from the
    subscription on the chosen device.
  - Views about a person (team limits, the dashboard, the reviewer choice before a run is placed,
    the chain brake and the flow budget) read the person's freshest reading for now.
- **Consequences:** migration `291_agents_limits_per_account.sql` (key
  `(user_id, provider, account_key)`; existing rows stay as one unknown-account reading until the
  person's first keyed reading replaces it). `ProvidersService.latestLimits` takes an optional
  scope (`runId` or `deviceId`). Settings → AI accounts and the composer show which account each
  device uses (PLQ-620). Later: the chain brake and the flow budget keep their baseline per account.
- **Links:** PLQ-619, PLQ-620, D9, D19, D57, D60, D65, D83.

<a id="d86"></a>
## D86 (2026-12-09) Optional modules are switched per org by an admin; Tailscale comes from the Marketplace, admin only

- **Context:** PLQ-624, owner question: can modules be turned on and off in Settings, and can
  Tailscale be installed from the Marketplace instead of being there from the start? The research
  (comment "Propozycja: moduły..." on PLQ-624) found that the server modules already talk only
  through services and events, and that a per-org flag pattern exists (`org_feature_flags`, the
  canvas preview). The owner accepted the recommendation ("według rekomendacji" = a2, a4, a6, b1,
  2026-12-09).
- **Decision:**
  - Every server module declares a **manifest** next to `register(ctx)`: `id` (its directory name),
    `optional` and `requires` (hard dependencies). It extends D4; discovery and the service
    registry are unchanged.
  - **Core modules, always on:** chat, agents, runners (D60), marketplace, files, dashboard,
    desktop and, for now, tasks (D76: onboarding ends with a project). **Optional:** canvas, a2a,
    knowledge, workflows, automations, team.
  - An org **admin or owner** switches an optional module on or off for the org, in Settings, at
    run time, without a restart (`PUT /api/orgs/:orgId/modules/:id`, audited as
    `org.module.toggle`). **Default: every module is on.**
  - A module that is off keeps **all its data**; nothing is deleted. Its **migrations always run**.
    Turning it on again restores everything.
  - While a module is off in an org, its `/api/<id>` routes answer **404 `module_off`** for that
    org (closed code, D24); later each module also stops giving its agent tools and skips the org
    in its schedulers and listeners (one PR per module).
  - Turning off a module that another enabled module **requires** is refused with the list of
    dependents (409 `module_dependency`); turning on a module whose requirement is off is refused
    with the list of what is missing. Soft dependencies (`services.optional(...)`) only hide
    actions.
  - Modules are not preview features: they get their own Settings panel, not "Experimental"
    (D46, D54).
  - **Tailscale is installed from the Marketplace** (a catalog app that switches on the built-in
    integration). Installing it is **admin only**, an exception to D74 like AI providers. D51 is
    unchanged: secret sealed on the server, only `api.tailscale.com`, one-time short-lived keys.
- **Consequences:** core migration `036_core_org_modules.sql` (`org_modules`, no row = on);
  `ModulesService` (`ctx.services.modules`: `isEnabled`, `list`, `offIds`, `setEnabled`);
  `GET /api/modules`; the module state in the WS `hello` (`modulesOff`) and the event
  `modules.changed`; server capability `org-modules`. Follow-ups: the web filters navigation,
  routes, settings panels and slots and gets Settings > Modules; the per-module "off" behaviour;
  Tailscale from the Marketplace (PLQ-637). Public routes outside `/api/<id>` (A2A cards,
  webhooks) check the switch in their module's own PR.
- **Links:** PLQ-624, PLQ-636, PLQ-637, D4, D24, D46, D51, D54, D60, D74, D76.
- Extended by D94 (module settings in the manifest).
- Extended by D97 (Linear, GitHub and Sentry as optional integration modules).
- Extended by D98 (Tailscale and the workspace tools as optional modules).

<a id="d87"></a>
## D87 (2026-12-10) One composer everywhere; no row above the field

- **Context:** PLQ-627, the owner (2026-12-10): the field in a DM with a person, a DM with an agent,
  a channel, a group DM with people and agents, and on the agent page each looked a bit different and
  had different options ("I want it the same everywhere, i.e. all functions, unless it is a private
  conversation with only another human"), and "above the input there is information about the
  project: we do not need that information here".
- **Decision:**
  - **One frame.** Every conversation's composer and the agent page's start field are the same
    rounded field over a bar (`ComposerFrame` in `ui/ComposerField.tsx`): "+", the controls, Send.
    A thread reply and an edited message keep the one-row field.
  - **One set of controls where agents answer:** a channel, a DM with an agent and a **group DM with
    an agent in it** (before: no controls) get "Plan", the repository and device chips, the autonomy
    chip and (with a DM agent) the model. A conversation of **people only** (a DM or group DM without
    an agent) has the same bar with "+" and Send only.
  - **No row above the field.** The project line is gone. The repository and my device (with the
    Claude account it pays from, D85) are chips in the bar; the choice, its storage and what the
    server checks are unchanged (D83, D60 c1, D65). A continued Claude Code tab shows no chips.
    The slot `chat.composer.context` is removed.
  - **The agent page** uses the same chips and the round send button for "Run". Choices still belong
    to the one run (D84). Needs the owner's confirmation: it keeps Ctrl/⌘+Enter to start (Enter adds
    a line), so a stray Enter does not start a paid run; it has no "+" (a run start takes no files),
    no @mentions and no "/" menu (one agent, no conversation).
- **Consequences:** supersedes D82's "a DM between people keeps the plain field", D83's row above the
  field and D84's where row. `docs/DESIGN.md` ("Composer") and `docs/ARCHITECTURE.md` (slots) say so.
  The run page's "Add an instruction" field keeps the one-row frame for now.
- **Links:** PLQ-627, D82, D83, D84, D85, D60, D65.

<a id="d88"></a>
## D88 (2026-12-10) A conversation with an agent can be deleted, only by the person alone in it

- **Status:** proposed in PLQ-638 (the conservative proposal of the issue); **waiting for the
  owner's confirmation in the pull request**.
- **Context:** PLQ-638, owner report (2026-12-10): the tab menu of an agent conversation
  ("<Agent> · Main", "+", the "Archived" section) only archives a conversation; nothing deletes one.
  The server had only `PATCH /api/chat/conversations/:id` (`archived`, `hidden`).
- **Decision:**
  - **Who:** "Delete" exists only for a conversation tab of a DM / group DM where the caller is the
    **only person**; the other members are agents. A conversation with another person, a channel,
    and another person's conversation are refused (the menu does not offer it); archive and close
    stay as they are there (D14: DM membership is identity, nobody deletes history others share).
  - **What:** the tab, its messages and thread replies, their attachments (the stored bytes when
    nothing else uses them), its decision requests, and the content of its agent runs: prompt,
    result, error, transcript, tool output, approvals, plans, decisions, diff comments, shares,
    and the device session of the run ("End", D67). The main tab ("Main") is the DM itself and is
    not deleted.
  - **What stays:** the run rows with their status, times, people, provider and model, and their
    usage and cost (`agent_turn_usage`), so admins keep seeing usage and cost (D11). They keep
    only where they belong (the DM channel, so they stay private runs; the project; the trigger),
    not the conversation.
  - **A working agent:** the delete is **refused** (409 `conflict`, key `conversationRunActive`, "Stop it first")
    while a run of the conversation has not finished; nothing is deleted then. It does not stop the
    run on its own.
  - **Confirmation:** the app asks first and says it cannot be undone.
  - **Audit:** `chat.conversation.delete` with counts only (messages, attachments, runs), no content.
  - Run content goes through the agents service (`AgentsService.eraseConversationRuns`); the chat
    module never touches agent tables.
- **Consequences:** `DELETE /api/chat/conversations/:id`, the `chat.conversation.deleted` event,
  "Delete conversation…" in the tab menu and on archived entries. No migration. Not covered yet:
  agent memories written from the conversation (D66), handoffs that quote it, and result review
  snapshots in a repository stay; a follow-up decides about them.
- **Links:** PLQ-638, D9, D11, D14, D66, D67.

<a id="d89"></a>
## D89 (2026-12-10) Archived projects are read-only; an admin deletes an archived project for good

- **Context:** PLQ-631: there was no way to delete a project, and archiving was hidden in
  Settings > Projects > edit. Archived projects disappeared from pickers but stayed writable through
  the API. The owner chose option A with a permanent delete (2026-12-10).
- **Decision:**
  - **Archive** is reversible: admins archive the current project from the top bar's project menu
    (with a confirmation) or from the project's edit dialog. Archived projects are listed in
    Settings > Projects > **Archived** with **Restore** and **Delete**.
  - An archived project is **read-only**: every write to a project-scoped route (a `:projectId`
    path parameter, `/api/projects/:id/...`, tasks of the project, project documents, putting a
    channel, workflow or automation into it) is refused with 409 `project_archived` and a clear
    message (en + pl). Reads stay allowed. Archiving, restoring and deleting the project itself are
    not affected.
  - **Delete** is permanent and only for an **archived** project, by an **admin or owner**, with the
    project name typed to confirm in the web. `DELETE /api/projects/:id` answers 409
    `project_not_archived` for an active project and 409 while a run of the project is in progress.
  - Deleted: the project's tasks (with comments and history), boards and columns, knowledge
    documents, the rules switches, the code index, the permission, stop, network and autonomy
    rules, gate rules, the project's repositories, and the repository clones and worktrees under
    `HIVE_DATA_DIR` (a `path` repository on the server is never deleted, only pruned).
  - Kept, without the project link (nulled): channels, workflows and their runs, agent runs,
    automations. **Usage and cost stay.** Agent memories keep their plain project id as a note of
    origin.
  - Each module removes its own data through `ctx.onProjectDelete` (one transaction with the
    project row; files after the commit), never through another module's files. The delete is
    audited as `project.deleted` with the project id only (no name or content) and announced with
    the event `project.deleted` (ids only).
- **Consequences:** `ModuleContext.onProjectDelete`, `projectArchived()` in the server SDK, API error
  codes `project_archived` and `project_not_archived`, server capability `project-delete`, event
  `project.deleted`. No migration (the existing foreign keys already cascade or null; the modules
  now do it explicitly). Follow-ups: automations whose actions name the deleted project (e.g.
  "create a task in project X") are not rewritten and fail at run time until edited.
- **Links:** PLQ-631, D9, D24, D36, D76, D86.

<a id="d90"></a>
## D90 (2026-12-10) Every version starts again at 0.1.0 before the first release

- **Context:** PLQ-642, the owner (2026-12-10): nothing has been released to other people and only
  the owner uses Hive5, so the app, the desktop app, hive5-core, the code plugins and the
  Marketplace catalog all start at 0.1.0. The issue named this decision D87; that number was taken
  on `main` the same day (one composer), so it is D90.
- **Decision:**
  - **One-time reset, before the first release.** The npm workspaces, the desktop app
    (`apps/desktop/package.json`, `tauri.conf.json`, `Cargo.toml`, `Cargo.lock`, the Arch
    `PKGBUILD`), `apps/web/package.json` (D77: the same number) and the hive5-core crate
    (`Cargo.toml`, `Cargo.lock`, `schema/hive5-core.openrpc.json`) are 0.1.0.
  - **Plugins and catalog:** for every code plugin (`plugins/<slug>/`) and catalog item
    (`catalog/<kind>/<slug>/`) only the newest version's content stays, moved to `0.1.0/`, with its
    own `version` 0.1.0, one changelog entry ("First release.") and dependency ranges `^0.1.0`;
    `manifest.sha256` is recomputed with `hashPluginDir`. Older version directories are deleted.
  - **Immutability starts with the first release.** This reset overrides "published plugin /
    catalog versions are immutable" once; from the first release on a change is a new version again
    (AGENTS.md §2, §3).
  - **hive5-core:** 0.1.0 already has every protocol feature the server and the desktop use; the
    minor version is still bumped with every protocol change from now on (the next one makes it
    0.2.0), because a running daemon with the same or a newer version is reused (`take_over`).
    Nothing compares hive5-core version numbers: features and capabilities decide.
  - **"What's new" (D77):** the 0.2.0 release notes became the 0.1.0 entry (same text, date
    2026-12-10); the owner rewrites them for the first release if needed. The `lastSeenRelease`
    logic is unchanged.
  - **Unchanged:** applied migrations (checksummed; core migration 034 still stamps `0.1.0`), the
    A2A `protocolVersion`, the runner protocol number, the OpenRPC spec version, the default
    `version` of an agent row (`1.0.0`, an entity version in an applied migration).
- **Consequences:** installations in an existing database point to versions that no longer exist,
  so the owner's server and the demo get a fresh database; old hive5-core releases (0.3.0 to 0.7.0)
  are removed from hive5.run and 0.1.0 is published; runners and the desktop app are reinstalled on
  devices (a running daemon with a higher version would otherwise be reused). Tests that pinned old
  plugin versions test 0.1.0 and its English texts.
- **Links:** PLQ-642, D37, D45, D77.
- Superseded in part by D142 (hive5-core has the app's version; no minor bump per protocol change).

## D91 (2026-12-10) Code carries no comments; it describes itself

- **Context:** PLQ-644, the owner (2026-12-10): comments are not needed, the code has to describe
  itself. A first pass (#327) removed noise comments; this removes the rest, before the PLQ-643
  refactor.
- **Decision:**
  - **No comments** in TypeScript / JavaScript, Rust (including `///` and `//!` doc comments), CSS,
    shell scripts, YAML and TOML. What a comment said goes into a name, a type, a named constant or
    a test; a reason that has to stay (security, a decision) goes into one line of the module
    README or the docs and cites the decision (`Dn`).
  - **Allowed kinds**, nothing else: licence and attribution notices (AGENTS.md §8); tool
    directives (`eslint-disable…` with its reason, `/* global … */`, `@ts-expect-error`,
    triple-slash references, shebangs, `prettier-ignore`, `# shellcheck disable=…`, Rust
    `// SAFETY:` comments that clippy `undocumented_unsafe_blocks` requires, the `# vX` version note
    Dependabot keeps next to a pinned action SHA); Rust doc comments that are product output: the
    descriptions in the published JSON Schema / OpenRPC of the runner protocol (items deriving
    `JsonSchema`) and the `hive5-core --help` text (clap `Parser` / `Args` / `Subcommand` /
    `ValueEnum`).
  - **Out of scope:** applied SQL migrations (checksummed), Markdown, catalog content (prompts are
    content), HTML, generated files (`apps/web/src/platform/bindings.ts`), ignore files,
    Dockerfile and PKGBUILD.
  - **Enforced** by `npm run check:comments` (`scripts/check-comments.ts`, part of `npm run check`):
    it parses TS/JS with the TypeScript API and lexes Rust, CSS, shell, YAML and TOML, and fails on
    any comment outside the allowed kinds; `node scripts/check-comments.ts --fix` removes them.
    Rust is covered by the same script, so no separate clippy lint.
  - **Empty `catch {}`** is allowed by ESLint (`no-empty` with `allowEmptyCatch`): it says "ignored on
    purpose" without a comment.
  - **Decision traceability:** `docs/decision-map.md` lists which files implement which decision
    (generated from the removed comments that cited one); the removed comments stay in the git
    history of the PLQ-644 change.
- **Consequences:** the desktop bindings (`apps/web/src/platform/bindings.ts`) are regenerated
  without the JSDoc that came from Rust doc comments. Shell scripts whose `--help` printed their
  header comment print the same text from a `print_help` heredoc. The code plugins' files changed
  and their `manifest.sha256` was recomputed (pre-release, D90).
- **Links:** PLQ-644, PLQ-643, #327, D90.

## D92 (2026-12-10) Size and quality limits as a ratchet; target module shape

- **Context:** PLQ-643 measured the code (`RunManager` 2771 lines, 223 functions over 100 lines,
  372 web API calls without a response schema, 0.86 % duplicated lines) and planned a
  behaviour-preserving refactor in waves. The owner accepted the recommendation (a1, b1, c1, h1, j1,
  k1 among others). Wave 0 (PLQ-647 for TypeScript, PLQ-648 for Rust) stops the numbers from growing
  before the refactor starts.
- **Decision:**
  - **Ratchet, not a big bang (b1).** Every limit is an error for new code at once. Code that was
    over a limit when it came in is listed in a committed baseline with its current size or count;
    a baselined entry may not grow, and when it shrinks the baseline is lowered in the same PR (the
    check fails until it is). Entries that drop under the limit or whose file is gone are removed.
    Nobody raises a baseline entry or adds one to get a check green; resetting a baseline needs a
    new owner decision.
  - **TypeScript size** (ESLint rule `hive/size-limit`, production code only, tests exempt): a file
    has at most **600** code lines (non-blank, non-comment), a function **120** (TSX **200**,
    components). Baseline: `tools/eslint-config/size-baseline.json` (per file: its lines and its
    over-limit functions by qualified name). Targets for later tightening: 400 per file, 80 per
    function (TSX 150), a module's `register()` under 80.
  - **Counted rules** use ESLint bulk suppressions (`eslint-suppressions.json`, a count per file and
    rule; more fails, fewer fails until pruned):
    - no `as unknown as` in production code (parse with a schema or fix the types);
    - **h1:** no `api.get<T>()` / `api.post<T>()` / `api.put<T>()` / `api.patch<T>()` /
      `api.delete<T>()` in `apps/web`: a new call passes a response schema; the existing ones are
      migrated per module (PLQ-643 wave 3);
    - **c1:** type-aware `@typescript-eslint/switch-exhaustiveness-check`, `no-floating-promises`
      and `no-misused-promises` for `apps/server`, `packages` and the plugin tests; `apps/web`
      follows later. The code of plugin versions (`plugins/<slug>/<version>/`) is not linted by
      ESLint at all, as before.
  - `npm run lint` runs ESLint and `node scripts/lint-baseline.ts --check` (no baseline names a
    missing file); `npm run lint:baseline` lowers both baselines and never raises one.
  - **Rust size** (PLQ-648): clippy `too_many_lines` with `too-many-lines-threshold = 120` in both
    crates' `clippy.toml`; an existing longer function carries `#[allow(clippy::too_many_lines)]`
    and an entry in `scripts/rust-fn-size-baseline.json`. `node scripts/check-rust-fn-size.ts` (in
    `npm run check` and CI) fails when such a function grows, when a new allow appears, and when one
    shrinks until `--update` lowers its entry. Target: 80.
  - **Duplication:** `jscpd` (MIT, devDependency) in `npm run check` and CI as `npm run check:dup`,
    configured in `.jscpd.json`: at most **1 %** duplicated lines (clones of at least 8 lines and 60
    tokens) in production TS, TSX, JS and Rust; tests, i18n catalogs, generated files and older
    plugin versions are ignored. Target: 0.5 %.
  - **Target module shape** (for the refactor and new code): a server module is `index.ts`
    (manifest and a short `register`), `routes/<resource>.ts`, `service/<domain>.ts`, `repo.ts` and
    `schemas.ts`. **j1:** a service is composed from small per-domain factories
    (`createTaskComments(deps)`) in the existing `createXService` style, not classes per domain.
    Handlers live in tables (`satisfies Record<Kind, Handler>`) instead of long `switch` / `match`
    blocks; dependencies are narrow functions rather than whole services.
  - **k1:** integrations (Linear, GitHub, Sentry) become optional server modules
    (`integrations-linear` and so on) that the host knows only through events and ports, switched on
    per org as in D86; the core keeps no integration-specific queries.
  - Behaviour stays the same: wave 0 changes tooling only, the refactor PRs move code.
- **Consequences:** `npm run lint` takes about 31 s instead of about 14 s on a 20-core machine
  (type information for the server and packages); peak memory is about 3.4 GB. Touching a baselined
  file means lowering its entry when it shrinks (`npm run lint:baseline`). Not yet enforced from
  the PLQ-643 proposal: `complexity`, `consistent-type-assertions` for object literals, type-aware
  rules in `apps/web`, `react-hooks/exhaustive-deps` as an error.
- **Links:** PLQ-643, PLQ-647, PLQ-648, PLQ-422, D86, D91.

<a id="d93"></a>
## D93 (2026-12-10) The repository does not name sources of inspiration

- **Context:** PLQ-645, the owner (2026-12-10): Hive5 was only meant to take ideas from other
  projects, so the repository should neither copy their code nor name them. The PLQ-645 audit
  confirmed that no code was copied apart from the attributed herdr-core wire-format client, and
  found 76 lines in 25 files that named projects or products Hive5 only took ideas from (rules,
  `NOTICE`, docs, old decisions, the landing page). The owner chose "according to the
  recommendation" (a2, b1, c1, d1).
- **Decision:**
  - **The repository does not name sources of inspiration; only licence-required attributions and
    real integrations stay.** Real integrations keep their names (herdr, Orca, Rex, Claude, Codex,
    OpenAI, GitHub, GitLab, Linear, Sentry, Jira, Notion, Vercel, Tailscale, among others). Required
    attributions stay where they are: `NOTICE` "Included code" (herdr-core), the attribution in
    `crates/hive5-core/src/workspace/herdr_live.rs`, the Contributor Covenant in
    `CODE_OF_CONDUCT.md`, the OFL font licence, `LOGOS.md`, the Claude SDK notice.
  - Licence rule without project names (`AGENTS.md` §8): from a copyleft or noncommercial source,
    ideas only; outside code only under a permissive licence, with an attribution in the file and
    an entry in `NOTICE` (`THIRD_PARTY_NOTICES.md` when the licence needs the full text); a new
    dependency is named in the PR with its licence. The list of specific projects is kept outside
    the repository.
  - **a2:** a one-time redaction of the names in older entries of this file (D3, D5, D6, D20,
    D29, D39, D68-D71, D73, D82) and in `docs/decision-map.md`: each name is replaced by a neutral
    description, and what each decision decides is unchanged. This is the only exception to the
    append-only rule; the git history keeps the original text.
  - **b1:** no git history rewrite.
  - **c1:** `npm run check:names` (`scripts/check-names.ts`, in `npm run check`) holds the
    forbidden names only as SHA-256 hashes of normalised words and 2-3 word phrases and fails with
    `file:line` on one outside an allowlist of files with required attributions, applied
    migrations and published (non-latest) plugin and catalog versions.
  - **d1:** the landing page names no other product ("Channels, threads and DMs").
  - Applied migrations stay as they are (immutable); the forbidden-name check allowlists them.
- **Consequences:** supersedes D6 and D20; updates D39 (`NOTICE` has no "Acknowledgements"
  section). A PR that takes an idea says "own implementation" without naming the source. Adding a
  name to the check means adding its hash, never the plain text. Licence gaps found by the audit
  (manifest `license` fields, a bundled third-party licence file, logo attributions, the Docker
  image's LGPL dependency, one copyright holder) are handled separately.
- **Links:** PLQ-645, D6, D20, D39.

<a id="d94"></a>
## D94 (2026-12-10) A module declares its settings in its manifest

- **Context:** PLQ-643 (code quality audit, plan row 3.1, the owner chose "according to the
  recommendation" = a1 to k1). Module settings lived in the core: `ModuleSettings` (17 fields) and
  `MODULE_ENV_KEYS` (21 keys) in `apps/server/src/core/config.ts`, so every new module setting
  changed a shared file.
- **Decision:**
  - The manifest (D86) gets an optional `settings`: a zod schema over the environment variables
    the module reads, usually with a `.transform` to named, typed fields. It lives in the module's
    `settings.ts`.
  - The core parses it generically: `loadConfig` keeps the non-secret `HIVE_*` / `HIVE5_*`
    variables in `config.moduleEnv` (never the keys in `SECRET_ENV_KEYS` or names ending in
    `TOKEN`, `SECRET`, `PASSWORD`, `AUTH_KEY`); `loadModules` parses each module's schema against
    it before the first `register` runs and gives the result as `ctx.settings`. A rejected value
    aborts start with the module id and the variable. `ctx.config` in a module has no
    `moduleEnv`: a module reads only what its own schema declares.
  - A module types its context as `ModuleContext<z.output<typeof schema>>` (e.g. `ChatContext`).
  - Variable names and defaults are unchanged. `HIVE_LEGACY_SERVER_RUNTIME` stays a core setting
    (`config.legacyServerRuntime`) because agents, automations and workflows read it through the
    core helper `agentServerMode`.
- **Consequences:** the core has no `ModuleSettings`, `MODULE_ENV_KEYS` or `AgentRuntimeMode`; a
  new module setting changes only that module. Shared env parsers (`envOffWhenZero`,
  `envPositiveMs`, `envMsAtLeast`, `envCsv`, `envString`) come from `sdk.ts`.
- **Links:** PLQ-643, D4, D86, D92.

<a id="d95"></a>
## D95 (2026-12-10) Service layers: chat, agents, tasks, workflows call down; upward calls go through ports

- **Context:** PLQ-643 plan row 3.2 (wave 3). The service registry hid one big module: agents,
  chat, tasks and workflows called each other's services in both directions (every pair of the
  four formed a cycle), 37 service members were optional (34 methods such as `append?()` and 3
  sub-services), so callers checked whether a method existed, and two late bindings (`ResultReviews.setRunStarter`,
  `RunnersService.setOrphanHandler`, plus `DiffComments.setDeps`) wired dependencies after construction. The owner accepted
  the recommendation of the plan (a1 to k1; D92: "dependencies are narrow functions rather than
  whole services").
- **Decision:**
  - **No optional members on service interfaces** (`packages/contracts/src/services/*`). Every
    method a service declares is implemented; whether a module is present is decided by
    `ctx.services.optional('<name>')`, never by checking a method. A method nothing implements is
    removed (`ChatService.searchMessages`).
  - **No setters that wire a dependency after construction.** A dependency is a constructor or
    factory argument; a dependency on a later object is a closure. A capability one module needs
    from a module that depends on it is a **port**: a small interface in contracts
    (`packages/contracts/src/services/ports.ts`), provided by the implementing module in the
    registry under its own name. `RunnersService.setOrphanHandler` becomes the `runOrphans` port
    (provided by agents when it is ready, as before).
  - **Layers:** `chat` < `agents` < `tasks` < `workflows`, the order of their migration ranges
    and of their foreign keys (AGENTS.md §4). A module calls the services of lower layers
    directly. It reaches a higher layer only through a port named after the pair
    (`chatAgents`, `chatTasks`, `chatWorkflows`, `agentTasks`, `agentWorkflows`, `taskWorkflows`),
    which lists only the methods it uses and is provided by the higher module next to its service.
    ESLint rule `hive/service-layers` enforces this for production code.
  - **Ports, not events, for these calls.** Every upward call needs an answer or must finish
    before the caller goes on (erase a conversation's runs before deleting its messages, start a
    run and stream it). The bus delivers asynchronously and nobody awaits handlers, so turning
    these calls into events would reorder them. Events stay for notifications that need no
    answer.
- **Consequences:** a test that replaces a higher module with a fake also provides the port (the
  same fake object). `automations`, `team` and the integrations are outside these layers for now;
  their cycles (agents and tasks with automations) go with plan row 3.3 (integrations as
  modules). Adding a module to the layers is an edit of the rule's options in
  `tools/eslint-config/index.mjs` and of this list.
- **Links:** PLQ-643, D92, D86.
- Superseded in part by D100 (the consequences about `automations`: it is layer 5 now, the apps runtime moved to the `apps` module).

## D96 (2026-12-10) Stored JSON is decoded by a schema; a bad row falls back safely and is logged without content

- **Context:** PLQ-643 plan row 3.7 (owner choice "according to the recommendation", D92). The
  server read JSONB columns and JSON inside them with `as` casts (`agent_run_events.data` as an
  activity event, a run's stored provenance, handoff context, workflow revision info, the
  multi-review carry, task agent runs, Linear task context, integration settings). A row that did
  not match its type could crash a request or, for provenance, be trusted as if it were valid.
- **Decision:**
  - A JSON value read from the database goes through a zod schema per column (or per key inside a
    column) with `safeParse`, never an `as` cast. The schema describes what the server actually
    writes, older shapes included: no length caps that the writer never had, optional fields that
    were optional when written, `null` accepted where old rows may hold it.
  - **A row that does not match uses a fallback, and the fallback never widens authority.** A
    malformed stored provenance becomes an untrusted one (`UNTRUSTED_RUN_PROVENANCE`, kind
    `event`, not on behalf of the owner), never "no provenance" (which means full capabilities for
    legacy runs). A missing provenance stays missing. Other fallbacks are "empty" (no assignee, no
    carried reviewers, no revision fields) or skip the bad item (a run event, a list entry).
  - **A list is never shortened on write because of a bad entry**: task agent runs keep unreadable
    entries as they are and only skip them when looking a run up.
  - **The fallback is logged with where, not what**: column name, row id, zod issue path and code
    (`decodeJsonColumn` / `decodeJsonArray` in `apps/server/src/core/json-column.ts`, exported from
    `sdk.ts`). Values, messages and keys of the row are not logged.
  - Public HTTP responses stay the same: raw run events in `GET /runs/:id` are returned as stored;
    only derived views (activity rows, summaries, continuation prompts) skip unreadable events.
- **Consequences:** follows the `runnerHold` codec from plan row 2.2a. Rows typed only through a
  query generic (for example `automations.trigger` / `actions`) and manifests from the plugin
  registry are not covered yet and stay a follow-up.
- **Links:** PLQ-643, D92, AGENTS.md §5 (safe defaults).

<a id="d97"></a>
## D97 (2026-12-10) Linear, GitHub and Sentry are optional integration modules

- **Context:** PLQ-643 (code quality audit, plan row 3.3; the owner chose "according to the
  recommendation", here k1 and f1). The Linear sync lived in `tasks`, the GitHub and Sentry project
  mapping, CI checks and GitHub access in `automations`, and lookups by GitHub repository and
  Sentry project in the core (`identity.findReposByGithub`, `findReposBySentry`). A new integration
  touched the core, the contracts, a host module and the plugin.
- **Decision:**
  - Each integration is its own server module: `integrations-linear`, `integrations-github`,
    `integrations-sentry`. They are **optional** (D86) and switched per org in Settings → Modules.
    The default is **on** for every org (no `org_modules` row = on), so existing orgs keep what
    they had. While one is off in an org, its routes and webhook answer 404 `module_off`, its
    listeners, schedulers and ports skip the org; nothing is deleted.
  - The host modules know them only through **bus events and narrow ports** in
    `packages/contracts`: tasks gives `taskSync` (find by source, tombstones, create and update
    with an `origin`, activity) and `task.updated` carries `origin`; automations gives the app
    settings and accepts a per-app project mapping (settings with the derived mapping, an event
    payload with its project and repository, a check of a settings patch); consumers of GitHub
    access and CI checks call the `github` service of `integrations-github`. The ports follow D95: they live in
    `packages/contracts/src/services/ports.ts` (`taskSync`), the `github` service is a module service
    (`services/github.ts`), and the integration modules are layers above `workflows` in
    `hive/service-layers`, so they only call down.
  - **Data stays where it is (f1):** `project_repos.github_repo`, `project_repos.sentry_project`,
    `projects.settings` keys and `task_boards.linear_team` keep their columns and the core keeps
    storing them with the repository row (the project API does not change). Lookups by those
    columns belong to the integration modules. No data migration; the modules have no migrations,
    so no migration range is allocated.
  - Public paths and responses stay the same (`/api/tasks/linear/*`, `/api/plugins/<app>/webhook`,
    the CI and access results); environment variable names stay the same.
- **Consequences:** two PRs: Linear first, then GitHub and Sentry together (they share the
  automations mapping port). The core loses `findRepoByGithub`, `findReposByGithub` and
  `findReposBySentry`; `AutomationsService` loses `githubAccess` and `ciChecks`. A new integration
  is a new module that uses the ports, without core or host changes.
- **Links:** PLQ-643, D4, D36, D86, D94.

<a id="d98"></a>
## D98 (2026-12-10) Tailscale and the workspace tools leave runners as optional modules

- **Context:** PLQ-643 (code quality audit, plan row 3.4; the owner chose "according to the
  recommendation"). `runners` held the device registry and `/ws/runner`, but also the Tailscale
  integration (D51, from the Marketplace since D86) and the external workspace tools herdr, Orca
  and Rex (D54) with their routes, live views and Orca handoffs. D86 said Tailscale comes from the
  Marketplace, yet it could not be switched off as a module.
- **Decision:**
  - Two new server modules, both **optional** (D86) and switched per org in Settings → Modules.
    The default is **on** (no `org_modules` row = on), so every org keeps what it had.
    - `tailscale`: the connection, the sealed secret, its routes, the tailnet device list and the
      one-time auth keys. It provides the `tailscale` service (`createAuthKey`, `discardAuthKey`);
      the runners install command uses it only when "Add VPS" asks for an auth key. Installing the
      Marketplace item stays admin only (D86), an uninstall still deletes the stored connection,
      and an org that connected before PLQ-637 still gets the item installed on start. D51 is
      unchanged.
    - `workspace-tools`: the herdr, Orca and Rex adapters on the server: local session routes,
      live views, the Orca handoff and the device settings push. Each tool stays its own
      experimental feature, off by default (D12, D46, D54); the module switch comes on top, so a
      tool works only when both are on.
  - `runners` keeps devices, pairing, the runner hub and runs. The hub stays the only end of
    `/ws/runner`; the `hive5-core` protocol does not change. The device record keeps its
    per-tool switches and `PATCH /devices/:id` keeps storing them.
  - While a module is off in an org, its routes answer **404 `module_off`**; nothing is deleted.
    Off `tailscale`: "Add VPS" shows no Tailscale option and the install command refuses an auth
    key. Off `workspace-tools`: devices get every tool switched off (as with the preview feature
    off), the Orca poller skips the org, and the web hides the tool settings, pages and the task
    panel.
  - Paths and responses stay the same (`/api/runners/tailscale*`, `/api/runners/local-sessions*`,
    `/api/runners/orca/*`), so the desktop and web keep working. The tables stay where they are
    (`runner_tailscale_integrations`, migration 807; `runner_orca_handoffs`, migration 815): no
    data migration, no new migration range.
- **Consequences:** two PRs: `tailscale` first, then `workspace-tools`. The web gets a `tailscale`
  module with the Integrations → Tailscale panel and a `workspace-tools` module with the tool pages,
  the task panel, the notices and the per-device switches (slot `devices.device.tools`). Runners
  provides the `deviceWorkspace` service (devices and the hub) and the module gives runners the
  `workspaceGate` port (D95); without the module a device gets every tool off after its hello.
  `HIVE_RUNNER_LIVE_LEASE_MS` and `HIVE_ORCA_HANDOFF_POLL_MS` keep their names and move with it.
- **Links:** PLQ-643, PLQ-637, D12, D46, D51, D54, D60, D86, D95, D97.

<a id="d99"></a>
## D99 (2026-12-11) A run started by a workflow, an automation or a task waits in a queue at the device limit

- **Context:** PLQ-676. The owner on the demo: with a device limit of 2 runs at once (D81), a third
  run started by a workflow or an automation failed with "The device is busy with other runs". The
  owner wants such work to wait in a queue and start when a slot frees up. The proposal with the
  options (a queue on the server in the database, a queue in Hive5 Core on the device, retries in
  workflows and automations) is on the issue; the owner had already asked for a queue instead of
  an error, and the recommended option was implemented.
- **Decision:**
  - The queue lives on the server, in `agent_runs`: the run stays `waiting_for_runner` (D60) and
    `runner_wait_reason` says why (`offline`, or `busy` for "no free slot on the device"). No new
    table and no Hive5 Core protocol change: older runners keep working.
  - The limit is the device limit `maxConcurrentRuns` (D81), the only one there is. The server
    knows it from the runner's `hello` and counts the runs it tracks on that device; when no slot
    is free it does not send the job. A `run.rejected {busy}` from the device (a race, or a folder
    already in use) puts the run back in the queue instead of failing it.
  - It applies to runs started by a workflow, an automation (schedule, webhook, event) or for a
    task (`context.taskId`). A run a person starts by hand in chat keeps the old behaviour (it fails
    at once as busy and offers "Hand off..." / "Move to the server").
  - Order: first in, first out per device by the time the run was started. A new run does not
    overtake waiting ones, even when a slot is free. Fairness between workflows is plain FIFO.
  - A slot frees when a run on the device ends; the server then starts the oldest queued runs while
    slots are free. The device coming online and the periodic sweep start queued runs too.
  - The payer's limit is checked again when a queued run actually starts (D9); a used up limit
    fails the run with "Hand off..." and never moves it to someone else.
  - A queued run waits at most 24 hours, then fails with its own message (not "no device").
  - It can be cancelled like any waiting run; "Move to the server" and "Hand off..." stay.
  - It survives a server restart (state in the database); runs that had already started are
    adopted from the device, not started again.
  - The run page shows the chip "Queued", the device and the place in the queue; the transcript
    gets a "Queued..." line; the chat notice says the reply waits for a free slot.
- **Consequences:** migration `294_agents_run_queue.sql`; `RunnersService.freeSlots`,
  `RunnerSink.busy`, `AgentRunDetails.runnerWaitReason` and `queuePosition` in `@hive/contracts`;
  `agents/run/queue.ts`. D81 left queueing open; this decides it.
- **Links:** PLQ-676, D9, D60, D81.

<a id="d100"></a>
## D100 (2026-12-12) The apps runtime is its own required module `apps`; automations becomes a service layer

- **Context:** PLQ-673 (follow-up of PLQ-643 wave 3). After D95 and D97 two service cycles were
  left, `agents` with `automations` and `workflows` with `automations`, plus one with
  `marketplace`. All of them went through the apps runtime (installed app plugins with their
  settings, tools, actions, project mapping and webhooks), which lived in the optional
  `automations` module although agents, workflows and the integration modules need it too. The
  proposal on the issue gave three options (A: a new module with the runtime, B: only ports,
  C: only the read side in a new module); the owner chose **A without renaming the table**.
- **Decision:**
  - A new **required** server module `apps` (`optional: false`, no switch in Settings → Modules)
    owns the apps runtime: the store (marketplace settings, else the sealed row), the runtime and
    actions, the per-app project mapping (D97), the settings editor, the secret encryption and the
    webhook route `POST /api/plugins/:slug/webhook`. Its service is `AppsService`
    (`packages/contracts/src/services/apps.ts`) without optional methods (D95); the two methods
    typed by the plugin SDK (`tools`, `load`) are added by declaration merging in
    `apps/types.ts`.
  - `automations` keeps the engine, the schedules, polling and the delivery part of the integration
    summary. Its `/api/automations/integrations*` routes keep their paths and answers and call
    `apps` downward.
  - Upward calls from `apps` (an app's `AppContext.emit`, and the webhook's `emitTrigger` with the
    run ids of the 202 answer and its `module_off` check) go through the port `appAutomations`
    (`emitTrigger`, `isOn`) in `ports.ts`, provided by `automations`. The marketplace's
    `AppContext.emit` and the fallback app context in `agents` use the same port. Without the port
    (automations not loaded) the webhook answers 404 `module_off`.
  - Layers in `hive/service-layers`: `apps` 0, `chat` 1, `agents` 2, `tasks` 3, `workflows` 4,
    `automations` 5, `integrations-*` and `workspace-tools` 6. `integrations-github` and
    `integrations-sentry` use `apps` for `registerAppMapping` and `appSettings`.
  - **Data stays (f1):** the table `automation_integrations` keeps its name and rows, no migration;
    the secrets keep the same key derivation, so existing rows read as before. The layer of `apps`
    does not follow its migration range (it has no migrations and no foreign keys).
  - API paths, the webhook answers (202 body, 401 `invalid_signature`, 404 `module_off`, rate
    limit 300 a minute) and the web app stay the same.
- **Consequences:** `AutomationsService` loses `appSettings`, `registerAppMapping`, `appTools`,
  `runAppAction`, `listAppActions` and `checkAppAction`; `AppProjectMapping` and
  `AppSettingsSnapshot` move to `services/apps.ts`. Tests that load `automations` also load `apps`.
  The marketplace still lists automations of a channel template through `automations` (marketplace
  is outside the layers). Building an `AppContext` in three places (marketplace, the agents
  fallback, the apps runtime) is left for a separate issue. Supersedes the consequences part of
  D95 about `automations`.
- **Links:** PLQ-673, PLQ-643, D86, D95, D97.

<a id="d101"></a>
## D101 (2026-12-12) "Clone to this device": the desktop clones a project repository with the person's own git login

- **Context:** PLQ-669. On the demo (2026-12-11) the owner did not know where the code of a project
  should come from on a device: a device runs an agent in a project only after someone clones the
  repository by hand and maps the path in Device → Projects, and the Knowledge → Code index lives
  only on the server. The proposal on the issue had three options: A, a local clone on the desktop
  with the person's git credentials; B, A plus a clone command over `/ws/runner` for headless
  runners; C, a clone with the org GitHub token. The owner chose A now, B as a separate issue
  later, C not.
- **Decision:**
  - Device → Projects in the desktop app shows "Clone to this device" next to a project
    repository without a local path. Only a click starts a clone; nothing clones on its own.
  - `hive5-core` clones (local RPC `repo.clone {repoId, url, branch?, dir}` with progress
    notifications and `repo.clone.cancel`, capability `repo-clone`; the button is hidden for a
    daemon without it). The webview reaches it only through the Tauri commands `core_repo_clone` /
    `core_repo_clone_cancel` (no generic shell or file system channel).
  - It uses the person's local git credentials only (credential helper, `gh auth login`, SSH key).
    The org GitHub token never goes to the device (HIVE5-CORE §10.5, D48); without access the UI
    says to configure git on the device (`gh auth login` or an SSH key).
  - Default folder `~/Hive5/<project-slug>/<repo-slug>`; the root is `cloneRoot` in `runner.json`,
    and the person can pick another folder per clone. `git clone --filter=blob:none` (history is
    fetched on demand).
  - Safety: only `sourceKind` `github` / `url` with https or ssh addresses without credentials,
    `GIT_ALLOW_PROTOCOL=https:ssh`, `GIT_TERMINAL_PROMPT=0`, hooks and fsmonitor off, no
    submodules; the clone goes to `<dir>.partial` and is renamed after success; the target must
    be absent or empty; then the origin is checked and the desktop saves the path like a chosen
    folder (`check_repo_path`, `runner.configure {repos}`). Errors map to i18n messages (en, pl);
    no URL or credentials in logs.
- **Consequences:** protocol change in `docs/HIVE5-CORE.md` §19, `protocol.ts` and the OpenRPC
  schema; additive, `contractRevision` stays 1. Headless runners keep mapping by hand
  (`hive5-core runner --repo`) until option B.
- **Links:** PLQ-669, D36, D48, D60.

<a id="d102"></a>
## D102 (2026-12-12) A project channel run gets the project's only repository on the server too (refines D36)

- **Context:** PLQ-677 (PLQ-671 part 2). A run started from a message in a project channel got the
  project's only repository on a device (`deviceRoute` + `resolveRepoRoute`), but on the server it
  worked in a scratch folder, because `planRunRepo` ignored `context.projectId`. The same message
  behaved differently depending on where it ran. The proposal with options A to E is on PLQ-671;
  the owner chose option B on 2026-12-12.
- **Decision:**
  - A run from a channel with `projectId`, without a task and without `context.repoId`, gets the
    project's only repository on the server as well: its own worktree through `workspaces.forRun`
    (branch `hive/run-xxxx`), with write access, the same as on a device.
  - A project with several repositories: no guessing (D36) and no repository question for such a
    run. It works in the agent's scratch folder, and the "No repository" note (PLQ-671 part 1)
    points at the repository chip in the message composer.
  - DMs and group DMs never get a repository this way, only through the composer chip
    (`context.repoId`).
  - Server and device use one rule: `planRunRepo` (`agents/repo-routing.ts`) resolves the
    project step for both, `deviceRoute` no longer has its own fallback. The rule follows
    `context.projectId`, so a run started with only a project by another caller (the runs API, a
    workflow or an automation) gets the only repository on the server too, as it already did on a
    device. A run whose `channelId` is a DM, a group DM or an unknown channel does not.
  - `resolveRepoRoute` still never picks the primary repository by itself.
- **Consequences:** refines D36 ("for starts without a UI ... channels ... the agent asks with
  `request_decision`"): a run that names only a project does not ask, it works without a
  repository. A worktree per run in a single-repository project channel; `worktree-cleanup`
  removes them as for other run worktrees.
- **Links:** PLQ-677, PLQ-671, D36.

<a id="d103"></a>
## D103 (2026-12-12) The owner sets "Agents at once" of a remote device from Settings → Devices (extends D81)

- **Context:** PLQ-679. "Agents at once" (`maxConcurrentRuns`, D81) could be changed in the app
  only for the computer the app runs on, through Hive5 Core's local `runner.configure`. A headless
  runner on a mini PC or a VPS kept its limit in its own `runner.json`, changed by hand on the
  device and a restart (D81: "changing it from another device's app is not part of this"). The
  owner wants to set it for every own device from Settings → Devices, effective without a restart
  or a shell, and chose the transport below on the issue.
- **Decision:**
  - A new server → runner message over `/ws/runner`, `config.max_runs {requestId,
    maxConcurrentRuns}`, answered by `config.max_runs.result {requestId, maxConcurrentRuns |
    error}`. It is gated by runner feature `max_runs_config` (daemon capability
    `runner-max-runs`) that both sides announce in their hello. It is a narrow typed message for
    this one setting, not a generic config channel (a later change may generalize it).
  - The server stores nothing: `runner.json` on the device stays the only source of the value. The
    server forwards the change to the connected runner; the runner clamps it to 1…64, writes it
    into `runner.json`, applies it at once (the next run admission uses the new limit, runs already
    going keep going, no reconnect) and answers with the value in force. The server takes that
    answer as the device's limit (the D99 queue uses it) and the UI shows what the runner reported.
  - Only the device owner changes it (`PUT /api/runners/devices/:id/max-runs`, D48, D60); admins
    see the value read-only.
  - An offline device or a runner without the feature: the last reported value, read-only, with a
    hint ("start the device" / "update the runner"). A runner that cannot save `runner.json`
    answers with an error and keeps its old limit; the UI says the device did not confirm it.
  - The hint under the setting says what D99 decided: runs started by a workflow, an automation or
    a task wait in a queue at the limit; only a chat message past it is refused as busy.
- **Consequences:** protocol change in `docs/HIVE5-CORE.md` §3 and §10, `RunnerServerMessage` /
  `runnerClientMessageSchema` and `CORE_CAPABILITIES` in `@hive/contracts`, the OpenRPC and JSON
  schemas; additive, `RUNNER_PROTOCOL_VERSION` and `contractRevision` stay. `Device` gains
  `maxConcurrentRuns` (last reported, kept in the server's memory only) and `maxRunsSettable`.
  The local "This computer" setting keeps using `runner.configure`.
- **Links:** PLQ-679, D48, D60, D81, D99.

<a id="d104"></a>
## D104 (2026-12-12) A workflow that reads the task needs one; "Run workflow" never creates a task by itself

- **Context:** PLQ-680. On the demo an automation with a Linear `issue.created` trigger had only a
  "Run workflow" action with "Feature delivery". The workflow's steps use `{{task.title}}` and
  `{{task.description}}`, so with no task the PRD agent got empty input, answered "No PRD: this
  run has no task" and the run stopped at the requirements gate. The editor accepted the setup
  without a word. The catalog templates avoid it with "Create task" first and "Run workflow" for
  that task. The owner chose to make the gap visible and refuse the start, not to create a task
  implicitly.
- **Decision:**
  - A workflow definition **needs a task** when the templated text of any step references `task`
    (`{{task.title}}`, `{{ task['x'] }}`, ...). One helper computes it from the graph
    (`workflowNeedsTask` in `@hive/contracts`); the definition API, `WorkflowsService.listDefinitions`
    and the automation editor options expose it as `needsTask`.
  - Starting such a workflow without a task fails at once with a clear error, before any step
    runs, for every starter (automation, schedule, event, API, app). From an automation the
    message says `This workflow needs a task. Add "Create task" before "Run workflow" in the
    automation.`, otherwise `This workflow needs a task. Start it from a task.` The automation run
    records the failure on the "Run workflow" action.
  - "Run workflow" never creates a task by itself.
  - The automation editor warns on a "Run workflow" action whose workflow needs a task when no
    task reaches it (no task id, no earlier "Create task", and the trigger is not a task event).
    The warning has an `Add "Create task"` button, which inserts a "Create task" action before it and links
    it with `taskId: {{actions.<id>.task.id}}`. For Linear, GitHub and Sentry triggers the new
    action gets title, description and dedupe key from the trigger payload; its project is the
    automation's project, otherwise the person picks one and the warning stays until then. The
    warning does not block saving.
- **Consequences:** a start that used to run agents on empty input now fails with a 400. Starts
  from a task (task page, task events, `create_task` with `startWorkflowId`) always pass a task and
  are unchanged.
- **Links:** PLQ-680.

<a id="d105"></a>
## D105 (2026-12-12) Settings are grouped by topic, every panel says whom it changes, and the command palette finds every panel

- **Context:** PLQ-682. The owner: some settings are hard to find. Of the 24 tabs (admin view),
  Approval rules, Stop rules and Agent worktrees fell into the "Integrations" group because a
  central map in `SettingsPage.tsx` had no entry for them; the "Agents" group held 8 tabs mixing
  personal ones (AI accounts) with org-wide ones (autonomy, network, gate rules); "Autonomy" only
  pointed to the next tab; the overview listed 8 sections; the command palette listed 6 tabs and
  its ranking dropped every result whose path differed only in `?tab=`, so at most one settings
  tab showed. Of two proposals (A: keep the two-level tabs of D59 / D69 and regroup; B: a vertical
  section list in Settings) the owner chose A.
- **Decision:**
  - Six groups, in this order: **Your account** (Overview and profile, Appearance, Notifications,
    AI accounts, API tokens), **Agent work** (When a run ends, Approval rules, Stop rules, Agent
    worktrees), **Safety** (Autonomy and brake, Agent network, Gate rules), **Team** (Members, Team
    limits, Projects, Modules), **Connections** (Devices, Integrations, A2A agents, Knowledge
    search, Tailscale), **App** (App, Experimental). Within a group panels follow their `order`.
  - A module declares a panel's `group`, `scope` (`personal` | `org` | `mixed`), `hint` and
    optional `keywords` in `settingsPanels`; the shell keeps no map of module panel ids.
  - Under the panel tabs a neutral chip says whom the panel changes: "Only you", "Whole
    organization" or "You and the organization", with one sentence.
  - "Autonomy" and "Chain brake" are one tab, "Autonomy and brake" (`agents-autonomy`); the old
    `?tab=agents-chain-brake` opens it.
  - "Overview and profile" lists every panel the person can open, grouped, with its hint.
  - The command palette has one "Settings: …" entry per panel the person can open (role and
    modules respected), found by name, hint, group and keywords. The palette dedupes results by
    path and query string, not by path alone.
- **Consequences:** a new settings panel without a group or scope fails the typecheck. Docs that
  said "Settings → Agents → Chain brake" now say "Settings → Safety → Autonomy and brake".
- **Links:** PLQ-682, D59, D69, D94.
- Superseded in part by D113 (Settings groups and panels are listed in the section panel instead of two rows of tabs).
- Superseded in part by D212 (17 panels in five groups; a panel can have sections of several modules, each with its own scope and role; the overview is a page of its own).

<a id="d106"></a>
## D106 (2026-12-12) Every organization has a built-in Guide agent that cannot be removed

- **Context:** PLQ-684. The owner, 2026-12-12: "at the start there should be one agent right away, a
  main helper that helps me set up the app, answers questions and oversees the whole app". The
  proposal on PLQ-684 recommended a catalog agent installed by default, read only, with a product
  skill, removable like any agent. The owner accepted the recommendation with one change: "I don't
  want the helper to be removable".
- **Decision:**
  - The **Guide** is the built-in catalog agent `hive5-guide` (`catalog/agents/hive5-guide`), with
    the skill `hive5-product-guide` (how Hive5 works, where things are). Permissions `read_only`,
    model haiku, provider claude.
  - The marketplace module installs it in every organization that does not have it: at server start
    (existing organizations too) and when a person joins an organization. The installer, and so the
    agent's owner, is the organization owner (else the oldest admin, else the oldest member).
  - It **cannot be removed**: the agent and its skill cannot be uninstalled or turned off in the
    Marketplace (`PERMANENT_ITEMS`, `isPermanentItem`), and the agent cannot be deleted or turned off
    (`isGuideAgent`; 409). It can be edited and updated like any agent; a new catalog version comes as
    "Update available".
  - It obeys every rule an agent has: the caller pays (D9) and the run goes to the payer's device
    (D60); it never approves anything (D5, D7, D17); it answers in a channel only when @mentioned
    (D79); a DM with it is private (D11); its memory and lessons follow D10 and D16. It counts toward
    limits and "Agents at once" like any run.
  - The onboarding "First agents" step and the Dashboard's "First steps" do not count the Guide as
    an agent the team added (refines D76).
  - Later steps, each its own pull request: read-only tools that show the caller the state of the
    setup (devices, AI account, installations, what waits for them) in the caller's permissions
    (D66); a setup card in the Guide's DM that works without a model until the person has a device
    and an AI account; the Guide pinned for every person, "Ask the Guide" in onboarding Done, "First
    steps" and the command palette; a periodic health check as an opt-in automation, off by default.
    Actions with a confirmation card (D17) need a separate owner decision.
- **Consequences:** an organization always has at least one agent. Removing the Guide answers 409
  with "built into Hive5". Uninstalling the skill it uses is refused too.
- **Links:** PLQ-684, D5, D9, D10, D11, D16, D60, D74, D76, D79.

<a id="d107"></a>
## D107 (2026-12-12) Built-in items update themselves; `get_setup_status` shows the caller's setup

- **Context:** PLQ-685, D106 step 2. The Guide needs to see what is set up for the person it helps,
  and its instructions change with the app. A built-in item cannot be uninstalled (D106), so an
  organization that never clicks "Update" would keep an old Guide forever.
- **Decision:**
  - **Self-update:** at server start and when a person joins an organization, every built-in item
    (`PERMANENT_ITEMS`) with a newer catalog version is updated to it, as its installer (else the
    org owner). The update replaces edits made to the Guide's catalog fields, like any agent update.
  - **`get_setup_status`** (agent tool, read only, every agent) and `GET /api/agents/setup-status`
    return the setup of **the person the run acts for** (the caller, D9): their devices and which is
    online and preferred, their AI account connection per installed provider and the last known
    5-hour window use, the organization's installations with updates, modules that are off, project
    names, the number of people, the agents (the Guide marked built in) and the missing setup steps
    (`project`, `device`, `device_online`, `ai_provider`, `ai_account`, `agents`, `team`), each with
    where to do it. Nothing of other people's devices, accounts, DMs or runs (D11, D66). The tool
    tells the agent not to post device or account details in a channel unless asked.
  - The Guide 0.2.0 calls it first when someone sets up or asks why something does not work.
- **Consequences:** the owner's organization gets Guide 0.2.0 at the next start without a click.
- **Links:** PLQ-685, PLQ-684, D9, D11, D66, D106.

<a id="d108"></a>
## D108 (2026-12-12) A notification bell opens the Inbox; lists show a bounded page, never everything

- **Context:** PLQ-687. The owner: "a bell with notifications and recent activity, but the list can
  be very long and we do not want that: maybe pagination or only the last X items". The owner
  accepted the recommendation (last 20 and "Load more"). The Inbox (Dashboard tab, preview feature
  `inbox`, off by default) already has per-person read state, a counter and cursor paging; a second
  notification store would duplicate it.
- **Decision:**
  - A **bell** in the top bar (desktop) and the mobile header (module slot `shell.topbar.end`, the
    dashboard module's `InboxBell`) shows the Inbox counter (unread or needing the person, D62) and
    opens a panel with the **20 newest** Inbox items, "**Load more**" for the next 20
    (`before` cursor), "Mark all as read" and "Open Inbox". Opening an item marks it read and goes
    to its page. Decisions still open on their own page (D5, D17); urgent things still go to the
    Notice Island (D15).
  - The **Inbox preview feature is on by default**; a person or an org can still turn it off, and
    then the bell is gone too.
  - The Dashboard's **Recent activity** shows 8 items and "Show N more" (8 at a time, up to the
    server's 60), not the whole list at once.
- **Consequences:** every person sees the bell and the Inbox tab after the update unless they turn
  the preview off.
- **Links:** PLQ-687, D5, D15, D17, D62.

<a id="d109"></a>
## D109 (2026-12-13) The Guide's scheduled health check is an opt-in automation that writes to the author's DM

- **Context:** PLQ-689, step (f2) of the PLQ-684 proposal ("supervises the whole app"), which the
  owner accepted as recommended: a periodic review, off until someone turns it on. D18, D19 and D79
  rule out an agent that watches and acts by itself; D9 and D60 rule out a run nobody pays for.
- **Decision:**
  - Catalog automation **`hive5-health-check`** (Marketplace, kind automation): weekdays at 9:00
    Europe/Warsaw the Guide runs `get_setup_status`, recalls its last report and writes only what is
    new or still open (missing steps, an offline device, an AI account near its limit, updates,
    open questions). **Nothing new = `NO_CHANGES` = no message.**
  - **Opt-in:** it is not installed by default and is not a built-in item (D106); any member may
    install it. The person who installs it owns the automation: their account pays and their device
    runs it (D9, D60), and the Guide sees only their setup (D107).
  - The answer goes to the **DM between the automation's owner and the agent** (D11: only they read
    it). For that the automation format gets `replyTo: { dm: "owner" }` (engine field
    `replyToOwnerDm`; the editor offers "My DM with the agent" next to the channels).
  - Guide **0.3.0** describes the check; it never approves or changes anything (D5, D106).
- **Consequences:** one health check per organization (one catalog installation), owned by whoever
  installed it; others can create their own automation with the Guide and "My DM with the agent".
- **Links:** PLQ-689, PLQ-684, D5, D9, D11, D18, D19, D60, D79, D106, D107.

<a id="d110"></a>
## D110 (2026-12-13) Agents propose an action; the person runs it with "Do it" under their own rights

- **Context:** PLQ-691, step (c2) of PLQ-684. The owner: "rób akcje z potwierdzeniem jak rekomendujesz".
  The Guide is `read_only` (D106) and may never approve for a person (D5, D17). Switching it to
  `ask_first` would let it ask for every write tool, which is wider than setup needs.
- **Decision:**
  - New agent tool **`propose_action`** (read only, every agent): posts a card in the conversation
    with one concrete step and "Do it" / "Dismiss". Allowed steps: **install a Marketplace item**
    (agent, skill, guideline, workflow, automation), **create a task** in a project, **create a
    public channel**. Never: AI providers, apps and integrations (secrets, D74), roles and
    invitations, modules, deleting or uninstalling, approvals and gates (D5, D7, D17), anything for
    another person.
  - The server keeps the proposal (`agent_action_proposals`, migration 296): the browser sends only
    "accept" or "dismiss" for its id. Only **the person the run acted for** decides; others who can
    read the conversation see the card without buttons. The step runs **as that person, with their
    role checks** (a member cannot install what only an admin may). A card works once (pending, then
    done, failed or dismissed) and expires after 7 days.
  - The tool checks the step before posting (the item exists and is not installed, the project is
    in the organization) and works only in a chat conversation.
  - Guide 0.4.0 proposes these steps instead of only saying where to click.
  - `hive5-health-check` 0.2.0 depends on `hive5-guide@>=0.3.0`: built-in items update themselves
    (D107), so a pinned 0.x range would block the install. A starter-catalog test checks that every
    item installs next to the newest built-in items.
- **Consequences:** an agent still cannot change anything by itself; a person's click does.
- **Links:** PLQ-691, PLQ-684, D5, D7, D17, D74, D106, D107.

## D111 (2026-12-13) The Guide can sit on the computer desktop as a movable companion, off by default

- **Context:** PLQ-692. The owner: "czy mozemy zrobic zeby ten agent pomocnik byl takim pet ktory
  mozna przenosic w rozne miejsca na pulpicie? dodaj do ustawien", then chose option **a2** (on the
  operating-system desktop, desktop app only) over a companion inside the Hive5 window.
- **Decision:**
  - The desktop app can show the Guide (D106) in its own small window: transparent, no frame,
    always on top, not in the taskbar, on every workspace. It shows the Guide's mascot and a dot
    (honey, not amber: it is news, not a wait) when the Guide's DM has something unread. No
    message text is shown in it.
  - Click: the main window opens on the conversation with the Guide. Drag (mouse) or arrow keys
    (Shift: bigger steps): move it. A hover button hides it.
  - **Off by default** (AGENTS.md §5, device features are opt-in). Settings → App, desktop only:
    on/off, size (small/medium), reset position. All of it is stored on this computer only,
    together with the last position; a position that is on no screen any more falls back to the
    bottom-right corner of the main screen. Closing or hiding the window switches the setting off.
  - The companion window is a separate Tauri capability with only its three commands
    (`companion_look`, `companion_open_guide`, `companion_hide`) and moving itself: no keychain,
    Hive5 Core, store or opener. To make that possible every app command now needs an explicit
    grant (app ACL manifest); the main window gets every other command.
- **Consequences:** macOS builds enable `macOSPrivateApi` for the transparent window (this rules out
  the Mac App Store, not direct distribution). On Linux under Wayland the compositor may ignore the
  saved position and "always on top"; without a compositing window manager the window corners are
  not transparent.
- **Links:** PLQ-692, D106.
- Superseded in part by D112 (no hide button; a click opens a small Guide chat window).

## D112 (2026-12-13) The Guide companion opens a small chat window; only Settings hides it

- **Context:** PLQ-693. The owner, after trying D111: no hide button on hover, "tylko w ustawieniach
  mozna ukryc"; a click "otwiera cala aplikacje, a chce otworzyc czat tylko z tym agentem w osobnym
  malym oknie na pulpicie". Supersedes D111 in part (hiding and the click).
- **Decision:**
  - The companion has no hide button. Only Settings → App switches it off.
  - A click opens a separate small window (400 × 600, resizable down to 320 × 420, always on top)
    with only the conversation with the Guide, placed beside the companion on the same screen. A
    second click closes it. The main window does not open.
  - The small window is the same web app (`/guide-chat`, which opens the Guide DM) in a reduced
    shell: no sidebar, navigation, status bar, command palette, notifications, sounds, deep links
    or unread badge; the main window keeps those, so nothing is shown or counted twice. The
    onboarding gate is skipped there too: the Guide is the one who helps with setup (D106). It has the
    main window's command rights (same app, same session) and the same webview guard (CSP with the
    server origin, navigation and new-window rules).
  - Switching the companion off also closes the small chat window.
- **Consequences:** the companion window's own grants shrink to `companion_look` and
  `companion_open_guide` (which now opens or closes the chat window).
- **Links:** PLQ-693, D111, D106.

<a id="d113"></a>
## D113 (2026-12-14) Design v2: the Hive5 design system, Inter and JetBrains Mono, cool neutrals, the geometric agent bee and a rail plus section panel shell

Superseded in part by D236 (the rail and the section panel, the font on Apple devices).

- **Context:** PLQ-694. The owner made a design system for Hive5 v2 (tokens, components, example
  screens: a quiet, dense working tool with near-black or white planes, hairlines, Inter and JetBrains
  Mono, honey and bees as the only warmth) and chose, on 2026-12-14, how it replaces the earlier
  design decisions. PLQ-694 brings the foundation (tokens, fonts, `ui/*`, `docs/DESIGN.md`); the shell
  and the screens follow in their own issues (PLQ-695 and later).
- **Decision:**
  1. **Shell.** The frame is a 52 px icon rail, a 240 px section panel, a 44 px top bar, the content,
     an optional inspector and a 26 px status bar (desktop only). On a phone: a top bar and a bottom
     navigation with four sections and More. Supersedes D44 and D59 (the single sidebar with sections
     and the tab bars that replaced its sub-items) and D71's pinned-agent tile grid.
  2. **Agents and people.** In the UI an agent is the geometric bee (`AgentAvatar`: a honey-family
     body with two stripes and two wings on a rounded tile; each agent its own hue from the honey
     family; sizes 20 / 26 / 40 / 64 px; a status dot). People are round initials (or their photo).
     Plush bees stay only for brand moments: splash, sign-in, first run, empty states and the desktop
     companion (D111). An agent's uploaded avatar keeps working.
  3. **Type and colour.** Inter and JetBrains Mono, bundled from npm (`@fontsource-variable/inter`,
     `@fontsource-variable/jetbrains-mono`, OFL-1.1); no font CDN at runtime; Nunito is removed. The
     palette becomes the v2 cool neutrals with honey as the brand; dark and light are both supported.
     Supersedes D68's type and colour rules (system UI font, Nunito for brand moments, "colours
     unchanged"). D68's density, flat surfaces and motion stay; touch targets become 44 px (the
     design system's `touch` size) instead of 40 / 40 / 48.
  4. **Inspectors and drawers.** Where the v2 screens draw an inspector or drawer (the task drawer),
     the screen has one. Supersedes D61 in part (agent recommendation; the owner reviews it): the rest
     of D61 ("…" menus, dialogs, content on the page) stays.
  5. **Settings in the section panel.** Settings groups and their panels are listed in the section
     panel. Supersedes the two-level tabs layout part of D105; the grouping, "every panel says whom it
     changes" and the command palette finding every panel stay.
  6. **No emoji in the UI.** An agent's avatar is the geometric bee with a chosen hue or an uploaded
     image; a Marketplace item's icon comes from a stroke-icon picker; a person's status is text only.
     Stored emoji values are ignored by the UI; there is no data migration.
  7. **Help in the rail.** A Help item at the bottom of the rail opens a Help section panel with
     Support and What's new.
  - Amber stays "waiting for a person" only, and state stays a chip with a word (D15).
- **Consequences:** `apps/web/src/styles.css` maps the v2 tokens for both themes and keeps the older
  token names as aliases of the v2 values, so existing screens keep rendering; `ui/*` follows the
  design system components (Button primary / neutral / secondary / ghost, chips, Input, Switch, Tabs,
  Choice, LimitMeter, Kbd, Card, EmptyState, the geometric agent avatar with `plush` for brand
  moments). `docs/DESIGN.md` is rewritten for v2 and `AGENTS.md` §7 names the v2 tokens and the 44 px
  touch size. Points 1 and 5 to 7 are carried out by later issues (shell PLQ-695 and the screen
  issues); until then the current shell, Settings tabs, emoji avatars and status emoji keep working.
  The landing page (D47, D73) is not changed.
- **Links:** PLQ-694, PLQ-695, D15, D44, D59, D61, D68, D69, D71, D105, D111.
- Refined by D114 (point 2: empty states use the icon pattern, not plush art).
- Superseded in part by D120 (point 2: agents are plush bees at 40 px and up).

<a id="d114"></a>
## D114 (2026-12-14) Empty states use the v2 icon pattern; plush bees only on sign-in, first run, onboarding, the desktop pet and the splash

- **Context:** PLQ-706. D113 point 2 listed "empty states" among the moments for plush bees, while the
  StatesEmpty board of the v2 design shows every empty state as a quiet icon tile with "No
  illustrations of people". The owner chose on 2026-12-14.
- **Decision:** Refines D113 point 2.
  1. Ordinary empty states (an empty list, board, column, page, search without results) use the v2
     empty pattern: a quiet icon tile, one sentence of what goes here, one main action and at most
     one secondary (`ui/EmptyState`, `ListEmpty`).
  2. Plush bees appear only on sign-in, first run, onboarding, the desktop pet (D111) and the splash.
- **Consequences:** `EmptyState` keeps an `illustration` prop only for those brand moments; the
  Agents, Tasks (no project, empty board, empty column), Workflows, Knowledge, Marketplace and What's
  new empty states draw the icon. Other plush art outside that list (the What's new dialog and page
  header) moves to the v2 look in a follow-up. `docs/DESIGN.md` lists the plush moments.
- **Links:** PLQ-706, D113, D111.
- Superseded in part by D120 (point 2: agent avatars at 40 px and up are plush bees).
- Superseded in part by D221 (point 2: the splash shows bees only on the first start and after an update).

<a id="d115"></a>
## D115 (2026-12-15) The Home composer is as wide as the page, always stays on Home and shows no payer label

- **Context:** PLQ-726. On Home the "Ask <agent> to..." composer and the greeting were narrower
  (`max-w-3xl`) than the widgets below them (`max-w-5xl`); the composer carried a "Stay on Home"
  switch and an "on your limit" label next to the send button. The owner chose on 2026-12-15.
- **Decision:**
  1. The composer and the greeting use the same width as the rest of the Home content.
  2. Sending from the composer always stays on Home; the progress row links to the conversation.
     The "Stay on Home" switch and the `askStay` dashboard setting are removed.
  3. The composer shows no "on your limit" label. Who pays is unchanged: the person who asks (D9).
- **Consequences:** `DashboardSettings.askStay` leaves the contracts; a stored `askStay` value in
  user settings is ignored. The strings `ask.stay`, `composer.payer` and `composer.payerHint` are
  gone.
- **Links:** PLQ-726, D9.

<a id="d116"></a>
## D116 (2026-12-15) Task and run composers have no project or repository picker; runs use the current project's default

- **Context:** PLQ-729. The chat composer and the agent start bar showed a repository chip next to
  "Runs on: Preferred device" with "Automatic (by the task and the project)" and the project's
  repositories. The user always works inside a selected project, so the choice is noise. The owner
  decided on 2026-12-15.
- **Decision:** Task and run composers show no project or repository picker. A run started there
  always works in the current project's default, resolved as "Automatic" was before (by the task and
  the project). The "Runs on" device chip stays.
- **Consequences:** `ComposerWhere` and `WhereChips` (agents module) drop the repository chip and no
  longer send `repoId`; a repository saved per conversation before D116 is ignored. Server
  validation of `repoId` is unchanged, so other callers keep working. Workflow composers ("New
  workflow", "Describe workflow") are handled separately (PLQ-731).
- **Links:** PLQ-729, PLQ-627, D83.

<a id="d117"></a>
## D117 (2026-12-15) New workflows use the current project; the Automations side panel lists your automations

Point 2 superseded by D174.

- **Context:** PLQ-731. "New workflow" and "Describe workflow" asked for a project although the user
  already works inside one, and the Automations side panel showed only templates until the user
  opened an automation, so their own automations and run history were one extra step away.
- **Decision:**
  1. "New workflow" and "Describe workflow" have no project picker; the workflow is created for the
     current project (none when no project is selected).
  2. The Automations side panel always lists the user's automations (scoped to the current project)
     and then the templates; choosing an automation opens its page with the run history directly.
- **Consequences:** `NewWorkflowDialog` and `DescribeWorkflowDialog` send the session project;
  `automations/panel.tsx` renders the list above the templates on every automations page.
- **Links:** PLQ-731.

<a id="d118"></a>
## D118 (2026-12-15) Knowledge search always runs hybrid; people do not pick a search mode

- **Context:** PLQ-732. The knowledge search UI offered a Hybrid / Keywords / Semantic choice (pills on
  Docs, a select on Code and in the filter dialog). The owner decided on 2026-12-15 that this is not a
  choice for the user.
- **Decision:** The web UI has no search mode control and always asks for `mode=hybrid` (documents,
  code and the code teaser on Docs). When semantic search is unavailable the server still falls back
  to keywords and the page says so.
- **Consequences:** The `mode` parameter of the knowledge HTTP API, the agent knowledge tools and the
  MCP server stays, because agents and tools still pass it. A `?mode=` in an old link is ignored by
  the web UI.
- **Links:** PLQ-732.

<a id="d119"></a>
## D119 (2026-12-15) The app's primary button uses the landing page's felt honey style

Superseded by D224.

- **Context:** PLQ-738, owner request. The app's honey primary button (`Button` `primary`, e.g.
  "New workflow") was a flat honey fill, while the landing page's primary button is felt: a warmer
  honey with a fine noise texture, a dashed inner stitch, an inner highlight and a pressed inset.
- **Decision:** the app's primary button looks like the landing page's: `--honey-felt` fill (hover
  `--honey-felt-hover`), the `--felt-nap` texture, a dashed inner stitch, `--shadow-honey-felt`
  (inner top highlight, inner bottom edge, a small drop shadow) and `--shadow-honey-felt-pressed`
  on active, `on-honey` text. Control heights (D68) and the button radius stay. This is the one
  exception to the "no resting shadows" rule of D113 / `docs/DESIGN.md`.
- **Consequences:** `btn-primary` in `apps/web/src/styles.css` carries the style, so every honey
  primary (the `Button` variant and the direct `btn-primary` users) changes together. Light theme
  uses a softer drop shadow than dark.
- **Links:** PLQ-738.

<a id="d120"></a>
## D120 (2026-12-15) Agents are animated plush bees at 40 px and up; the Marketplace gets felt art

- **Context:** PLQ-739, owner request. The owner wanted nicer agent avatars in the felt style of the
  landing page bees, animated and moving while the agent works, and illustrations for the
  Marketplace. Asked on 2026-12-15, the owner chose plush bees at the large sizes and the geometric
  bee at the small ones.
- **Decision:** supersedes D113 point 2 and D114 point 2 in part.
  1. An agent's avatar at 40 / 64 px (`Avatar` sizes `lg`, `tile`, `xl`: agent page, profile card,
     Marketplace cards and item pages) is the plush felt bee: the catalog agent's own art, else one
     of six default bees picked from the slug (D71). At 20 / 26 / 32 px (lists, chat, nodes) it stays
     the geometric bee. An uploaded image is shown as is at every size.
  2. The new plush art has no wings: the app draws two felt wings behind the bee. They sway slowly
     at rest, buzz while the agent thinks out loud, works or types and when it is done, and slow down
     while it waits for a person. The body keeps the mood motion (breathe, ponder, busy, lean, hop).
     Marketplace agent cards buzz on hover. Under `prefers-reduced-motion` nothing moves.
  3. A stored emoji is ignored at the plush sizes too (D113 point 6): no emoji badge; the bee is the
     default plush bee for that agent.
  4. Each Marketplace kind tab (agents, skills, workflows, automations, apps, channel templates)
     shows a felt banner illustration above its list; rules and providers have none.
  5. The art is generated (Codex image generation) from the existing splash and mascot art as
     style references: no third-party assets.
- **Consequences:** `ui/Avatar.tsx` chooses plush by size and draws the wings; `ui/mascot-mood.css`
  animates them and its mood selectors match the pose inside the tile (they did not before, so the
  geometric bee now moves too); the per-image eye rigs are removed with the old art.
  `public/mascots/*` is replaced, `hive5-guide.webp` is added; `public/marketplace/kind-*.webp` are new.
  The landing page is not changed.
- **Links:** PLQ-739, D71, D113, D114.
- Superseded in part by D121 (point 1: no seeded default bees; point 3: the plain bee).

## D121 (2026-12-15) One plain plush bee for agents without their own art; the Guide keeps its own bee, also on the desktop

- **Context:** PLQ-740, owner request, 2026-12-15 (chat). The Guide showed the Product Discovery bee because
  both catalog agents carry the 🧭 emoji, the desktop Guide was still the flat brand bee on a tile,
  and the automations and channel templates Marketplace banners drew a bee with a different head.
  The owner wants a generic agent that someone creates to be a bee without props (no magnifier,
  compass and the like).
- **Decision:** supersedes D120 points 1 and 3 in part.
  1. An agent without its own art (no avatar, or an emoji that is not a catalog agent's) shows the
     plain plush bee `default.webp`, the same one for every such agent. The six seeded default bees
     with props are no longer picked for agents.
  2. A catalog slug with its own art wins over another catalog agent's emoji, so the Guide always
     shows `hive5-guide.webp`.
  3. The desktop Guide companion (D111) is that plush bee with its felt wings, without a tile or
     background, breathing and swaying gently (nothing moves under `prefers-reduced-motion`).
  4. The automations and channel templates banners are redrawn with the same bee as the others.
- **Consequences:** `ui/mascots.ts` drops `defaultMascotFor` and `DEFAULT_MASCOT_VARIANTS`;
  `ui/Avatar.tsx` exports `PlushMascot` (the bare bee with wings) and uses it; `CompanionApp` uses it
  instead of `BrandBee`. The files `default-1.webp` … `default-6.webp` stay (onboarding uses one).
- **Links:** PLQ-740, D71, D111, D120.
- Superseded in part by D122 (agents are the plush bee at every size).

## D122 (2026-12-15) Agents are plush bees at every size; the app header is the app icon and Hive5

- **Context:** PLQ-741, owner request, 2026-12-15 (chat). The owner wants the plush agent avatars in
  the whole app, not the drawn geometric bee, and the honey logo tile at the top of the rail, which
  touched the macOS title bar, replaced by the app icon in the top bar.
- **Decision:** supersedes D113 points 2 and 6 in part, D120 point 1 and D121 in part.
  1. `Avatar kind="agent"` is the plush bee at every size (the catalog agent's own art, else the plain
     bee, D121); an uploaded image is shown as is. At 20 px (`xs`, lists) the wings stay still.
  2. The bee colour choice is gone: the avatar picker shows the plush bee and offers only an upload; a
     stored `bee:N` hue is ignored like an emoji.
  3. The sign-in brand panel, the What's new mark and the small Guide window header show plush bees too.
  4. The section panel's top row shows the app icon and "Hive5" instead of the organization name; the
     project switcher stays next to it. The organization is switched in the user menu (unchanged). The
     honey logo tile at the top of the rail is removed.
- **Consequences:** `ui/Avatar.tsx` loses the geometric agent face; `BeeMark` stays exported for
  non-avatar uses; `app/brand/BrandBee.tsx` is deleted.
- **Links:** PLQ-741, D113, D120, D121.

## D123 (2026-12-15) The Guide after onboarding, the app icon on the sign-in pages, the bell next to Search

- **Context:** PLQ-742, owner request, 2026-12-15 (chat). The onboarding Done step offered "Talk to
  Bug Triager" when agents were installed; the sign-in page still used the honey logo tile and still
  bees; the desktop "Signed in to Hive5" tab was bare text; PLQ-720 had moved the conversation's
  notification levels into the header's "…".
- **Decision:** supersedes the PLQ-720 "one bell" change and D75's phone rule for Members in part.
  1. The onboarding Done step's chat button opens the Guide (the first default agent); another agent
     only when there is no Guide.
  2. The sign-in page, the first run and the onboarding header use the app icon (as the section panel,
     D122). The brand panel's bees fly (hover and buzzing wings), the Guide in the middle; on phones
     and narrow windows a flying Guide bee sits next to the logo. Nothing moves under
     `prefers-reduced-motion`.
  3. The desktop sign-in return tab is a centred card with the app icon, a check, "Signed in to
     Hive5" and one line, in light and dark.
  4. The conversation header shows Members (channels, group DMs, also on phones) and the notification
     bell next to Search; the bell opens the levels. "Hand off…" in a DM with an agent is in the "…"
     at every width.
- **Consequences:** `app/brand/LogoTile.tsx` is replaced by `app/brand/AppIcon.tsx` (`AppIcon`,
  `AppMark`, `FlyingBee`); `ui/mascot-mood.css` gets the `flying` mood; `headerMenuItems` no longer
  takes members or notifications.
- **Links:** PLQ-742, PLQ-720, D75, D76, D113, D122.

## D124 (2026-12-16) Server git never reads agent-writable config; server runs keep their worktree

- **Context:** PLQ-747, found in the PLQ-743 review. During a server-workspace run the agent can
  write the workspace `.git` (config, hooks, refs, alternates). The server's own git (result review
  snapshot, merge commit, push, worktree cleanup) ran in that repository with the full server env, so
  a planted `core.fsmonitor`, filter or hook ran as the server. The owner decided on 2026-12-16
  (chat) how far the fix goes for worktree mode.
- **Decision:**
  1. Server git on a workspace runs with a server-owned git dir (`<HIVE_DATA_DIR>/review-git/...`),
     the workspace as work tree and its objects as data only: no workspace config, hooks, system or
     global config. Paths are walked without symlinks, alternates must stay inside the workspace or
     the trusted base repository, the merge needs the review branch and descent from the review
     start, and the push goes to the URL stored for the repository (on a device: the server-given
     GitHub repository and the accepted sha).
  2. Server runs keep their own worktree of the project repository (D102). The owner accepts the
     remaining risk that an agent can change the shared base repository's config, which the server
     still reads for `fetch` and `worktree add`; those calls get extra `-c` hardening only.
     Switching server runs to clones was offered and declined.
- **Consequences:** `agents/workspace-git.ts`, `review-git.ts`, `review-push.ts`, `core/git-env.ts`;
  the review mirror is deleted with its workspace. PLQ-747 stays open for point 2.
- **Links:** PLQ-747, D102, D11, D5.

## D125 (2026-12-16) Sandboxes keep the user's program folders read-only

- **Context:** PLQ-761. A host-run CLI found on PATH (Claude, Codex, Rex, Orca) is refused when it
  lies in a folder agent sessions can write. A daemon without `workspaceRoots` treats all of `HOME`
  as a workspace root, so the native installer's `~/.local/bin/claude` was refused and default
  installs no longer found `claude`. The owner decided on 2026-12-16 (chat).
- **Decision:** Sandboxes keep the user's program folders read-only (`~/.local/bin`,
  `~/.local/share`, `~/bin`) even when a session's cwd is `HOME`, so programs found there stay
  trusted for host runs.
- **Consequences:** bubblewrap mounts these folders read-only after the cwd and writable binds when
  they lie inside one (folders between the writable bind and the program folder are bound onto
  themselves, so they cannot be renamed away); Seatbelt denies writes to them after its allow
  rules, plus the folders in between. A cwd or writable path that is or lies inside a program
  folder is refused at session start and before every respawn. The host-binary check (daemon and
  desktop) exempts these folders from a workspace root around them; links out of them are still
  followed and checked, and version-manager shims (mise, asdf, rtx) are not trusted unless
  configured. Under bubblewrap a missing program folder inside a writable bind is created (0755)
  and then mounted read-only; a program folder that is a link inside a writable bind refuses the
  bubblewrap session (Seatbelt denies the link entry too). Codex running in its own macOS
  sandbox is refused when its cwd or a writable path holds a program folder, and the runner never
  offers a program folder for writing. Sessions without a sandbox are not a target: such an agent
  already has the user's full rights, so planting a program there gains nothing. By design a
  session whose cwd is `HOME` can no longer write tool data under `~/.local/share` (uv, pipx,
  pnpm, mise installs).
- **Links:** PLQ-761, PLQ-760, D5.

<a id="d126"></a>
## D126 (2026-12-16) Release downloads are hosted on GitHub Releases

- **Context:** the repository `mateuszpalak/hive5` is public now. The hive5-core runner binaries
  (PLQ-506) and the Arch package (PLQ-501) were stored in the R2 bucket `hive5-downloads` and
  served by the landing Worker. The owner decided on 2026-12-16 (chat) to host them on GitHub
  instead.
- **Decision:** release files are assets of GitHub Releases of `mateuszpalak/hive5`: `core-v<release>`
  for hive5-core and `arch-<package name>` for the Arch package; the pointer releases `core-latest`
  and `arch-latest` hold `LATEST`. The public URLs `https://hive5.run/download/*` stay: the Worker
  answers a file with a redirect to its asset and serves `LATEST` from the pointer release. None of
  these releases is marked Latest, which stays the desktop app's (`latest.json`, D23).
- **Consequences:** `packaging/core/release.sh` and `packaging/arch/release.sh` publish with `gh`
  (a token with `contents: write`) instead of Wrangler; the Worker has no R2 binding. Installers
  keep verifying the checksums they download, so the redirect to GitHub adds no trust. Files
  published to R2 before this change are reachable through `hive5.run` only after they are
  uploaded to their GitHub release (`--upload-only`); the bucket can be deleted afterwards.
- **Links:** D23.

## D127 (2026-12-17) Page-level actions use the honey primary button

- **Context:** page header actions ("Invite people", "New automation", "Edit", "Try again", Sign in)
  used a separate `neutral` button with an `ink` fill, which reads as a plain white button in the
  dark theme next to the honey primary buttons elsewhere. The owner asked on 2026-12-17 (chat) for
  them to be honey and for the same kind of buttons to look the same everywhere.
- **Decision:** the `neutral` button variant is removed. Page-level create and forward actions use
  `primary` (honey); a back link uses `secondary`.
- **Consequences:** `docs/DESIGN.md` describes three filled kinds less; every former `neutral` caller
  is `primary`. Honey stays the brand colour and never a state (D113).
- **Links:** D113, D119.

## D128 (2026-12-17) Limit meters show the used share, like the Claude account page

- **Context:** the owner saw different numbers in Hive5 than on the Claude account page
  (PR #24). Hive5 showed how much of a window was left; claude.ai shows how much is used. The owner
  decided on 2026-12-17 (chat) to show the used share.
- **Decision:** every limit meter, tooltip, status bar item and pause line shows "N% used"
  ("Wykorzystano N%") and the bar fills with the used share. A window whose reset time has passed
  counts as unused until a new reading arrives. Levels and thresholds stay the same (critical
  above 80 % used).
- **Consequences:** `apps/web/src/ui/LimitMeter.tsx`, `apps/web/src/ui/limit-meter.ts`, the status
  bar (`app/status-bar`), the shell meters (`app/shell/LimitMeters.tsx`) and the limit pause line
  (`modules/agents/limit-pause-card.tsx`). Team aggregates that say "most free" keep the free share.
- **Links:** D9.

## D129 (2026-12-17) Devices read the Claude plan limits themselves

- **Context:** outside the transitional server mode the server reads no limits (D60): the meters
  moved only when a Hive5 run on a device reported a `rate_limit` event, one window at a time, so
  usage on claude.ai or in another Claude Code session showed up late and the numbers differed
  from the Claude account page (PR #24). The owner decided on 2026-12-17 (chat) that devices read
  the limits themselves, like the server does.
- **Decision:** a connected runner with feature `provider_limits` reads the Claude plan limits on the
  device right after the hello and every 5 minutes (the `get_usage` control request of the Claude
  Code CLI, the data behind `/usage`; no prompt, nothing billed) and sends `device.limits`
  (HIVE5-CORE.md §10.9). The local method `providers.limits` asks for a reading at once. The server
  stores it as the device account's snapshot with a reading time per window (`fetchedAt` on each
  window).
- **Consequences:** `crates/hive5-core/src/provider_limits.rs`, the runner session tick,
  `packages/contracts/src/runner-protocol.ts`, the runners hub and runtime (`runner.device.limits`),
  `apps/server/src/modules/agents/device-events.ts` and `recordLimits`. The reading is untrusted
  and grants nothing; it only feeds the meters and the limit checks that already used device run
  readings (D9 unchanged). A daemon running as root reads nothing (§9.3).
- **Links:** D9, D60, D128.

## D130 (2026-12-17) The Home sidebar shows Live instead of My tasks, Agents, Channels and Team and limits

- **Context:** the Home section panel listed My tasks, the agents and the channels, which repeat the
  Tasks and Chat sections, while the agents working now (Live) sat on the Home page. The owner asked
  on 2026-12-17 (chat) to remove My tasks, Agents, Channels and Team and limits from the Home menu and move Live there.
- **Decision:** the Home panel shows Overview, Needs you, Inbox, then Live (agents working or
  waiting for a person, each with its plush avatar, D122), then due reminders and the limit meters.
  Team and limits is no longer a Home view; `/team` stays reachable from the limit meters and Settings. Live is no longer a block on the
  Home page.
- **Consequences:** Chat keeps its agents and channels in its own panel; My tasks stays in Tasks.
- **Links:** D113.

<a id="d131"></a>
## D131 (2026-12-18) The landing page shows the current app and uses the v2 design system

- **Context:** the owner asked on 2026-12-18 (chat, no Linear issue: Linear free limit) for the
  landing page to show the app as it looks now, to say which version is available to download, and
  for its styles to be closer to the app. The app moved to the v2 design system (D113: Inter and
  JetBrains Mono, cool neutrals, honey as the only brand colour, the rail plus section panel shell,
  plush bees for agents, D122), while the landing page still followed D68 / D73 (system UI face,
  Nunito for brand moments, the warm graphite palette) and showed the old single-sidebar shell.
- **Decision:**
  - The landing page mirrors the app's **v2 dark tokens** (D113) as plain CSS variables in
    `src/page.html`, with the app's older names as aliases; dark only (D47 stays).
  - **Type as in D113:** Inter for text and headlines, JetBrains Mono for commands and numbers, the
    app's own font files, self-hosted and loaded after the hero poster (LCP) with a metric-matched
    fallback, as in D73. Nunito is dropped from the landing page entirely: the link preview card
    (`og/card.html` rendered to `public/img/og.jpg`) uses Inter too (owner, 2026-12-18).
  - The landing **header** matches the app header (D122): the app icon instead of the old
    pentagon, with the wordmark "Hive" plus a honey "5" as before; the footer and the link preview
    card use the same lockup (owner, 2026-12-18).
  - The mock keeps the **Chat view** (owner, 2026-12-18: not the Home view).
  - The **app window** is a hand-built mock of the current shell: rail, section panel with the
    agents' plush avatars, top bar, the conversation, limit meters with "N% used" (D128) and the
    status bar. A gate in chat is a summary with "Open and decide" (D17). No emoji in the mock (D113);
    the hero pill "Hive5, read it as high five" keeps its hand emoji, a brand pun outside the app
    (owner, 2026-12-18).
  - The **download block** shows the version of the release GitHub marks Latest, read from
    `/download/version` (the Worker's edge-cached `latest.json` read, D126); without JavaScript or
    on any error the line stays hidden, never a guessed number.
- **Consequences:** supersedes D73's type and token rules (D68 face, Nunito); its contrast rules and
  "content, art and flow stay" stay. `apps/landing/README.md` ("Design", "Fonts", "Downloads"),
  `NOTICE` (the landing ships the Inter and JetBrains Mono files too). The Nunito files and
  `OFL-nunito.txt` are removed from `apps/landing/public/fonts` (and from the name-check allowlist).
- **Links:** D17, D47, D73, D113, D119, D122, D126, D128.

<a id="d132"></a>
## D132 (2026-12-18) Workflows and Project rules follow the top bar project without a page picker

- **Context:** the owner, 2026-12-18 (PLQ-784): the project is chosen once in the top bar, so the
  "Project: X" select next to the search on Workflows (Definitions and Runs) and on Knowledge →
  Project rules is redundant. The top bar already selects only the project (D36, D76).
- **Decision:**
  - Workflows Definitions and Runs show the top bar project (definitions without a project stay
    listed, as before); with "All projects" in the top bar they show every workflow and run. The
    page has no project select of its own.
  - Knowledge → Project rules shows the rules of the top bar project; with no current project it
    shows the "Pick a project" state that points at the top bar.
- **Consequences:** supersedes D66 e2 in part: Workflows no longer offers its own "All projects" /
  "No project" switch (runs without a project are seen under "All projects", as in D76). Automations
  keep their filter until the owner says otherwise.
- **Links:** D36, D66, D76; PLQ-784.

## D133 (2026-12-18) Chat messages stay out of the Inbox

- **Context:** the owner asked on 2026-12-18 (PLQ-782) to drop chat and DM messages from the Inbox:
  the app already shows unread messages per channel and DM, so listing them in the Inbox again only
  duplicates them.
- **Decision:**
  - The Inbox lists what waits for a decision or attention: workflow gates, tool approvals,
    handoffs, human tasks and the other dashboard decisions, agent activity, "Decide and report"
    flows, reminders and drafts. Chat mentions, DMs and thread replies are not Inbox items.
  - The item kinds `mention`, `dm` and `thread_reply` and the filters "Mentions" and "Threads" are
    gone; the `chat-threads` source is removed and the `decisions` source skips the dashboard's
    `mention` and `dm` decisions.
  - Unread chat stays where it was: channel and DM counters, the "Unread" section, notifications and
    the Notice Island. The dashboard Overview still shows unanswered mentions and DMs.
- **Consequences:** the Inbox counter (D62) and the bell (D108) no longer count chat messages. A
  reminder on a message and a draft still open their conversation in the Inbox details panel.
- **PRs:** PLQ-782.

<a id="d134"></a>
## D134 (2026-12-18) Sign-up and sign-in with e-mail and password next to Google

- **Context:** PLQ-787. The owner asked on 2026-12-18 for sign-up and sign-in with an e-mail and a
  password, so that a self-hosted server works without setting up a Google OAuth client. D50 added
  password login, but only the first admin could get a password; invited people still needed Google.
- **Decision:**
  - **Sign-up** (`POST /api/auth/signup`, name, e-mail, password) uses the same admission as a
    Google login (D41): an address on `HIVE_ALLOWED_EMAILS` / `HIVE_ALLOWED_DOMAINS` or with a valid
    invite. It does not widen who can join: the first allowlisted account on a server without an org
    becomes its owner exactly as the first Google user does, an invite joins the inviting org with
    its role, a removed member stays out. Without an allowlist the first admin still comes from the
    setup token (D50).
  - **Same session mechanism** as Google and the first-admin setup: a web cookie or a token for the
    native clients, an `auth.signup` and `auth.login` audit entry.
  - **Passwords:** scrypt from `node:crypto` as in D50 (no new dependency), at least 12 characters,
    constant-time comparison, a dummy hash for unknown e-mails. Sign-in is limited per client (10 a
    minute) and per account: 10 failed attempts in 15 minutes lock the e-mail for 15 minutes,
    counted for unknown e-mails too (in memory, per server process).
  - **No enumeration:** sign-in says "wrong e-mail or password" for every failure; sign-up gives the
    same refusal for an address that is not admitted and for one that already has an account.
  - **No silent account linking:** sign-up never attaches a password to an existing account, Google
    or not. A Google user who wants a password gets one from an operator through the reset
    command; Google sign-in keeps working for that account (the same e-mail is one account).
  - **On by default, switchable:** `HIVE_PASSWORD_AUTH=0` turns off password sign-in and sign-up;
    the first-admin setup (D50) and Google stay. Google stays available whenever it is configured.
  - **No SMTP:** no e-mail verification and no reset by e-mail. An operator resets a password on the
    server with `npm run password:reset -- <e-mail>` (new password from standard input or generated
    and printed once); it signs the account out of every session.
- **Consequences:** `GET /auth/config` reports `password` (the form is shown once the server has
  users) and `signup`; the sign-in page has "Create an account". No migration: the columns from
  `030_core_password_login.sql` are enough. D50's follow-up "letting invited people set a password
  (and resetting one)" is done.
- **Partly superseded by D171** (the limit of failed sign-ins per account).
- **Partly superseded by D150** (who may sign up with a password, and what a first Google login does).
- **Links:** D41, D50, D64; PLQ-787.

<a id="d135"></a>
## D135 (2026-12-18) The status bar shows the load of every online machine on the account

- **Context:** the status bar showed CPU and memory only for the computer running the desktop app.
  The owner asked on 2026-12-18 (PLQ-789) to also see the load of the other machines connected to
  the account, e.g. a VPS running a runner, and only of those that are online.
- **Decision:**
  - Connected runners report CPU and memory over the existing runner connection every 15 s
    (runner message `device.metrics`, feature `host_metrics`, HIVE5-CORE.md §10.9). Disk is optional
    in the message and not sent yet.
  - The server keeps only the **latest sample in memory** per connected device and drops it on
    disconnect; no history, no table. It is read through `GET /api/runners/devices/load`, scoped
    like the device list (own devices; all of the org for an admin, D11 does not apply: no run
    content).
  - The status bar item **Machines load** (on by default, also in the browser) shows the number of
    online machines and the busiest one (highest of CPU and memory); the tooltip lists each machine.
    Offline machines are not shown; an older runner without the feature is listed as an unknown load
    with a hint to update Hive5 Core. The desktop-only "Computer load" item stays for this computer
    (battery included).
  - The reading is untrusted: display only, it never routes or blocks a run.
- **Consequences:** `packages/contracts` (`device-metrics.ts`, `runner-protocol.ts`), `crates/hive5-core`
  (`host_metrics.rs`, the `sysinfo` crate, MIT, already used by the desktop shell), the runners module,
  `apps/web/src/app/status-bar`.
- **Links:** D9, D11, D113, D129.

<a id="d138"></a>
## D138 (2026-12-19) Pinning an agent orders the Agents section, it never empties it

- **Context:** the owner, 2026-12-19 (PLQ-794): after pinning one agent the chat sidebar's Agents
  section showed only that agent and the other agents' DMs moved down to Direct messages, "the wrong
  way round". D71 showed pinned agents instead of the recent ones.
- **Decision:** the Agents section lists pinned agents first (in pin order), then waiting and working
  agents, the Guide, and the agents of my most recent agent DMs (up to 6), each once. Pinning only
  moves an agent to the top; it never moves another agent's DM into Direct messages. Pin and unpin
  stay in the agent row's "..." menu (and its context menu) in the sidebar.
- **Consequences:** `agentTiles` in `apps/web/src/modules/chat/PinnedAgents.tsx`. Supersedes D71 in
  part (pinned agents replacing the recent ones).
- **Links:** D71, PLQ-719.

## D139 (2026-12-19) Automations follow the top bar project

- **Context:** the owner, 2026-12-19 (PLQ-799): Automations should take the project from the top bar
  too; D132 left their own "current / all / no project" filter in place.
- **Decision:** the Automations page has no project select of its own. With a project in the top bar
  it lists that project's automations and those without a project (as Workflows does, D132); with
  "All projects" it lists every automation.
- **Consequences:** extends D132 to Automations and supersedes the rest of D66 e2 for this page:
  automations without a project are no longer offered as a separate "No project" view.
- **Links:** D36, D66, D76, D132; PLQ-799.

## D140 (2026-12-19) The Guide window shows only the messages and the composer

- **Context:** the owner, 2026-12-19 (PLQ-800): the small Guide window (desktop bee click) stacked
  the native title bar, a shell header, the conversation header and the thread tabs above the
  messages, and a Plan / autonomy / device chip row above the field. The owner asked to keep only
  the messages and the input, with the chips as one button.
- **Decision:** the Guide window has no native title bar (borderless, rounded, with a shadow), no
  shell header, no conversation header and no thread tabs; it always shows the Main thread. It
  moves by a thin invisible strip along its top edge, resizes from its edges and closes by clicking
  the bee or with Esc. Plan, autonomy and device sit in one settings button next to "+" whose
  tooltip names the current choice; its popover also has "Open in Hive5", which shows the
  conversation in the main window.
- **Consequences:** `useCompactChrome()` (exported from `@/shell`) is true only in this window; the
  chat module hides its header and tabs with it and the agents module renders the settings
  button. Two app commands, `guide_chat_close` and `guide_chat_open_in_app` (an in-app path only),
  are in `main-window-commands`.
- **Links:** PLQ-692, PLQ-693, PLQ-800.

## D141 (2026-12-20) The landing page gets a polish pass: one hero call to action, a proof strip, pricing, a link footer

Context: the owner found the landing page not professional enough; an audit (PLQ-802) listed eleven fixes and the owner asked for all of them.

Decision: the hero has one honey download and an outlined "Self-host with Docker", no pill above the headline (the "high five" pun lives only in the Team limits section, which also removes the last emoji, D113). A proof strip under the app window states plain facts (open source Apache-2.0, your server, your AI subscription, desktop platforms); it never shows invented numbers, stars or quotes. The lifecycle is a timeline, the swarm one row, "where agents run" gets a topology diagram, the app window three tabs (chat, tasks, workflow). A pricing section says it is free and self-hosted and that whoever starts an agent pays with their own account (D9). The FAQ sits beside a GitHub link, and the footer has product, resources and project columns.

Consequences: the landing stays dark only (D47) and in the app's language (D73, D113, D119). New copy goes through `src/i18n/pl.ts`. Testimonials and real usage numbers are added only when they exist.

PRs: PLQ-802.

<a id="d142"></a>
## D142 (2026-12-21) hive5-core has the same version number as the app

Context: preparing the release 0.1.1, the owner was asked whether hive5-core goes to 0.2.0 (D90: the minor version grows with every protocol change, here `providers.limits`) or to 0.1.1. The owner wants one number: "the same number, unless I say otherwise".

Decision: supersedes the part of D90 that bumps the hive5-core minor version with every protocol change. The crate `crates/hive5-core` (`Cargo.toml`, `Cargo.lock`, `schema/hive5-core.openrpc.json`) always has the app's version (`apps/desktop`, `apps/web`, D77), changed in the same pull request. The release workflow refuses a tag when they differ. A daemon is still taken over by a newer one (`take_over`, same or newer version is reused), and compatibility is still decided by features, capabilities and the contract revision, never by comparing numbers (D90).

Consequences: 0.1.1 is the first release with one number; hive5-core 0.2.0 was never published. A release with no hive5-core change still gives the crate the new number; the headless runner release (`core-v<version>-g<commit>`) is cut when the crate changed. A protocol change no longer shows in the version number, so its pull request names the new methods in the release notes.

PRs: #54.

## D143 (2026-12-21) The agent profile dialog in chat shows only the header

Context: clicking an agent in chat opened a profile dialog (D44 layout, `profile.agent` slot) with the whole agent page block: About, model, where it runs, permissions, skills, autonomy level. The owner wants only a way to the full profile there.

Decision: the `profile.agent` dialog shows the agent's avatar, name, role, status, "Message" (outside a DM with that agent) and "Open the full profile". Details, autonomy and settings live only on the agent page.

Consequences: `AgentProfileSlot` no longer renders `AgentProfileBlock`; the agent page is the one place for them.

PRs: PLQ-808.

## D144 (2026-12-22) Agent replies in chat stay out of the Inbox and the bell

Context: the owner, 2026-12-22 (PLQ-811): every answer of the Guide in a DM showed up in the notifications bell as "Guide finished the work". The Inbox's agent activity source listed every run I started in the last 7 days, including the runs a chat message started, so D133's rule (chat stays out of the Inbox) was broken through agent activity.

Decision: extends D133. Agent activity in the Inbox and the bell skips runs started by a chat message (`context.chatMessageId`), unless the run is blocked (waiting for a decision) or a "Wait for me" run (D67). Their answer is in the chat, which already has its counters and notifications. Runs started elsewhere (tasks, workflows, automations, the agent page, A2A) stay agent activity.

Consequences: `agentActivitySource` in `apps/server/src/modules/dashboard/inbox-sources.ts`. The Inbox counter (D62) and the bell (D108) drop those items too. A chat run longer than a minute still notifies its person when it ends ("finished the work in the background", the agents module), and a failed one still notifies.

PRs: PLQ-811.

## D145 (2026-12-22) A task someone assigns to me shows in the Inbox and the bell

Context: the owner, 2026-12-22 (PLQ-814): the "You were assigned a task" notification appeared once and was then nowhere, neither in the Inbox nor in the bell. The notification is a live event only; the Inbox had no source for assigned tasks.

Decision: the Inbox gets a source "Assigned to me" (kind `task_assigned`, filter `assigned`): every task assigned to me now that someone else (a person, an agent or the system) assigned to me in the last 7 days, at creation or later. The item links to the task, says who assigned it, and is unread until I open it or mark it read; it needs no decision (D17). A task I assign to myself, or one reassigned to someone else, is not listed. The live notification stays.

Consequences: `assignedTasksSource` in `apps/server/src/modules/dashboard/inbox-sources.ts`, read from `task_activity`. The Inbox counter (D62) and the bell (D108) count these items. A new Inbox tab "Assigned to me".

PRs: PLQ-814.

<a id="d146"></a>
## D146 (2026-12-22) The server agent runtime is removed

Context: D60 moved agents to the payer's own runners and kept the old runtime inside `hive-server` for a transition, behind `HIVE_LEGACY_SERVER_RUNTIME=1` (h2, off by default since PLQ-575). The flag kept two extra execution paths (the hive5-core session daemon in the container, the in-process Agent SDK), a second sign-in and an unsandboxed way to run agents. The owner approved the removal on 2026-12-22 as part of the simplification work (PLQ-593).

Decision: supersedes the transition part of D60 (h2). The server has no agent runtime and no mode that turns one on: the flag, `HIVE_AGENT_RUNTIME`, `agentServerMode`, the `core` and `sdk` backends, the server-side `quickJudge`, the server sign-in, `GET /api/agents/runtime`, "Move to the server" and the daemon, bubblewrap and provider CLIs of the server image are gone. When the old variable is still set, the server starts and logs one warning that it has no effect. A run or a person's choice that names `server` is blocked with "Hand off..." / choose a device, never moved to another runner or payer (D9). hive5-core stays the desktop sidecar and the device / VPS runner.

Consequences:

- Rows with `runner = 'server'` stay readable; no data migration. An accepted result of an old server run can still be committed from its server worktree, and the worktree cleanup (D28 reviews, merged pull requests) still works.
- A team `default_runner` stored as `server` blocks accepted handoffs until the person picks a device. Before, with the mode off, it meant "no choice".
- Provider logins stored on the server are unused and are not deleted automatically: the person or an admin removes them ("Remove server login"). The entrypoint gives files of the old per-user session uids back to `node`, so the removal works.
- Two things worked only on the server runtime and are still missing on devices: an agent's Hive5 skills are not sent with a device job, and "remember" rules for a file path do not match a device run. They already did not work with the mode off; both need their own change.
- Upgrade notes: `docs/SELF-HOSTING.md` "Upgrading from the server agent runtime".

PRs: PLQ-593.

## D147 (2026-12-22) No compatibility with versions older than the first release

Context: the web app had about 70 checks for servers without a capability, and the runner protocol still had a fallback to version 1. The first release (v0.1.0, 2026-12-16) already reports every one of those capabilities and speaks runner protocol 2, so no released version needs either. On 2026-12-22 the owner approved dropping compatibility with versions older than 0.1.0 as part of the simplification work.

Decision: nothing older than v0.1.0 is supported. Both sides of the runner protocol refuse a version below 2 with a readable message that names the side to update, and neither retries in a tight loop. The web app has no gate for a capability that v0.1.0 has. What was added after v0.1.0 stays gated (today the runner features `provider_limits` and `host_metrics`, added in 0.1.1), and the server keeps announcing every capability, because released apps read them. Opt-in switches (herdr, Orca, Rex: D12, D46, D54) are not compatibility gates and stay.

Proposal for the owner to confirm: the support window is the current minor version and the previous one, counted from the first release. A gate names the release that introduced the feature, and a test fails when the gate has expired.

Confirmed by the owner on 2026-12-22: the support window is the current minor version and the previous one.

Consequences: `docs/ARCHITECTURE.md` (Contract revision and capabilities) has the rule, `docs/HIVE5-CORE.md` §10 the refusal. Changing the window changes `oldestSupportedRelease` and that section.

PRs: #89 (no Linear issue).

<a id="d148"></a>
## D148 (2026-12-23) Skills reach device runs as read-only files of the session

Context: an agent's Hive5 skills, including the Guide's, worked only on the server runtime that D146 removed. A device run did not get them. The owner asked for a fix on 2026-12-23.

Decision: closes the skills gap named in D146. The server puts the agent's skills (instructions and files) into the job when it sends the run to a device; the device writes them into the session's own folder, outside every repository, read-only for the agent, and removes them when the session ends. The device itself lists them to the agent, so the list has exactly the skills that are there. Claude and Codex get them the same way: a name, a description and the path of the instruction file, which the agent reads like any file.

- Skills grant nothing. The CLIs' own skill loading is not used, because Claude Code would apply `allowed-tools`, hooks and inline shell commands from a skill file.
- A skill that is missing, turned off in the Marketplace, too large or not safe to write is left out as a whole and said in the run; the run starts. A skill turned off in the Marketplace is not replaced by the catalog copy.
- A device older than the feature gets the run without skills, and the run says so (runner feature `run_skills`, a D147 gate added in 0.1.3).
- Limits per run: 2 MiB together, 256 KiB a file, 64 files a skill.
- A continued conversation gets the list in its message, because both CLIs keep the system prompt a conversation started with.

Consequences: `RunnerJob.skills`, `apps/server/src/modules/agents/skills.ts`, `crates/hive5-core/src/session_skills.rs`, `docs/HIVE5-CORE.md` §10.3 "Skills". Nothing is written into `.claude/skills` or `.hive` of a workspace any more. Payer, privacy and approval rules do not change.

PRs: no Linear issue.

<a id="d149"></a>
## D149 (2026-12-23) Rules on device runs use the directory the device reports for the current session

Context: "remember" rules for a file path never matched a device run (known gap in D146). The run stored its directory as `device:<id>:<path>`, and the rule check wanted a plain absolute path. The stop rules and the autonomy levels had the same input, so every absolute path counted as outside the working directory.

Decision (engineering choice, for the owner to review in the pull request):

- The device reports the directory at the start of each session. The server keeps it for that session only (`agent_runs.session_cwd`), takes it only from the run's own device and clears it at every dispatch. A continued run never uses the directory of an earlier session.
- A directory is usable as a root only when it is a plain absolute POSIX path (no `.`, `..` or empty parts, no backslash), at least two levels deep, and not a home directory or another shared parent (`/home/<name>`, `/Users/<name>`, `/mnt/<x>`, `/Volumes/<x>` and similar). The device names its own folder, so a wrong or very wide value must not turn a repository rule into a rule for the whole disk.
- Rules stay relative to the repository, with the scope they had (agent or project, repository, person). Existing rules keep their meaning.
- Without a usable directory a person is asked, also for a relative path.
- A patch counts as inside only when it only adds files and all of them are inside.

Consequences: migration 297. On a device run, Auto and Full now treat files inside the worktree as inside, as D32 describes, and the stop rules for recursive deletion and recursive permission changes no longer stop an absolute path inside the worktree that would pass as a relative one. All other stops are unchanged. Parallel runs in a temporary worktree, Windows paths and symlinked folders keep asking.

PRs: `fix/device-path-permission-rules` (no Linear issue).

<a id="d167"></a>
## D167 (2026-12-23) Signing and the image tags run in the `release` environment

Context: a pushed `v*` tag signed the desktop builds and moved `hive5-server:latest`, which self-hosters pull by default, without a human step. The signing secrets are repository secrets, so a workflow on any branch can read them (security audit, PLQ-862).

Decision (engineering choice, for the owner to review in the pull request): the jobs of `release.yml` that use signing secrets and the job that writes `:<version>` and `:latest` run in the GitHub environment `release`. The environment is meant to have the owner as required reviewer, to accept only `v*` tags and to be the only place with the signing secrets.

Consequences: the workflow alone is not a gate. GitHub creates a referenced environment without protection, so nothing waits until the owner applies the settings in `apps/desktop/README.md` ("Release gate"). After that a release needs two approvals: one for the desktop builds, one for the image tags. The per-platform images are still pushed by digest before the approval; no tag points at them.

PRs: PLQ-862.

<a id="d168"></a>
## D168 (2026-12-23) Desktop releases are built without secrets and signed in a separate job

Context: the step that ran the whole web and Rust build had the updater key and the Apple credentials in its environment, so any build script of a dependency could read them (security audit, PLQ-884).

Decision (engineering choice, for the owner to review in the pull request): `release.yml` compiles in `desktop-build`, with no secrets, read-only access and no caches. `desktop-sign` runs in the `release` environment (D167), installs only the Tauri CLI without dependency scripts, bundles the already compiled macOS app and signs the Linux and Windows files. `release-draft` has write access but no signing secret; it writes `latest.json` itself instead of using tauri-action.

Consequences: a bad dependency can still change what gets built, but it can no longer read the keys. The static runner binaries are built in an image pinned by digest, and Alpine packages are checked against Alpine's keys. Signatures over the checksum files are open, because the key has to come from the owner: `docs/RUNNER-VPS.md` has the steps.

PRs: PLQ-884.

<a id="d159"></a>
## D159 (2026-12-23) The server container trusts `X-Forwarded-For` only from its gateway and runs with fewer privileges

Context: the compose files trusted `X-Forwarded-For` from every private address. Any machine or container on a private network that reached the port could choose the address used for login limits and the audit log. The container also had Docker's default capabilities (security audit, PLQ-892).

Decision (engineering choice, for the owner to review in the pull request): without `HIVE_TRUST_PROXY` in `.env`, the server trusts loopback and the default gateway of its network, which is where a proxy on the host connects from. A value in `.env` is used as it is. The container drops all capabilities except those its entrypoint uses, cannot gain new privileges and has a process limit.

Consequences: an install whose proxy runs in another container or on another machine has to set `HIVE_TRUST_PROXY` when it upgrades; until then all its visitors share one address for the login limits. The image works out the gateway, and compose only marks whether the value is its own default, so an older image with the new compose file and a newer image with an older compose file both keep the previous behaviour.

PRs: PLQ-892.

<a id="d161"></a>
## D161 (2026-12-23) Changing the password signs out everything else, API tokens too

Context: PLQ-890. Only an operator could change a password (D134), so a person who lost a device had no way to end its session.

Decision (engineering choice, for the owner to review in the pull request):

- A person with a password changes it in Settings, with the current password. Wrong attempts count towards the sign-in limits of D134.
- The change ends every other session of the account and revokes its personal API tokens, as the operator's reset does. Only the session that made the change stays. Scripts and MCP clients need a new token.
- An API token can neither change the password nor create another API token.
- An account that signs in with Google only still gets a first password from an operator (D134).

Consequences: `GET|POST /api/me/password`, audit entry `auth.password.changed`. Tokens of paired devices are separate and stay.

PRs: `fix/plq-890-session-hygiene` (PLQ-890).

<a id="d154"></a>
## D154 (2026-12-23) Only its owner turns an automation on, and it starts only the owner's workflows

Context: PLQ-883 (security audit PLQ-857). An automation runs with the authority and the account of its owner. An admin could set one up or change it for another member, without that member agreeing, and read the result. A member's automation could start another member's workflow, and by D9 the author of that workflow paid. This entry records the choice made in the security fix; the owner has not confirmed it separately, and reviews it with the pull request.

Decision: applies D9, D5 and D11. Narrows D153 in one point: a change by an admin also turns another person's automation off.
- Only the owner of an automation turns it on. When somebody else sets it up or changes what runs (owner, trigger, actions, project, dedupe key, device), it goes off until the owner turns it on; the owner is notified. This includes changes made through the marketplace.
- Only the person a run ran for reads its payload and output. Admins see status, errors and timing.
- An automatic start uses only a workflow whose author is the automation owner. The payer rule of D9 does not change; the start is refused instead of being charged to somebody who did not set it up.

Consequences: an admin who wants to change and run a member's automation takes it over (becomes the owner). A team workflow installed by one person can be started automatically only by that person's automations. Migration 625 turns off automations that somebody else defined and the owner has not saved since. An existing automation with another author's workflow fails at that action, with a message that says why.

PRs: PLQ-883.

<a id="d169"></a>
## D169 (2026-12-23) Images from other hosts are links, and the server sends a content security policy

Context: security audit (PLQ-857). An image in a message or an agent's reply was loaded by every browser that showed the text, also from a foreign host, so the text could report to that host who read it and carry data out of a private conversation (D11). The web app had no content security policy; the desktop app had one.

Decision (engineering choice, for the owner to review in the pull request):

- An image from another host in Markdown shows as a link with its description and host. Nothing is loaded until a person opens the link, in the browser. "Click to load" inside the app was not chosen, because the policy below would have to allow images from every host.
- The server sends the web app the same policy as the desktop build: scripts, connections, fonts and images only from its own address (images also from the Google avatar hosts), no plugins, no frames. Inline scripts of the built `index.html` are allowed by their hash.
- No other site can show Hive5 in a frame. `Strict-Transport-Security` is sent only when the public address is `https://`, without subdomains.

Consequences: `apps/server/src/core/security-headers.ts`, `apps/web/src/ui/external-images.ts`. A new external source in the web app needs a change of both policies (server and `tauri.conf.json`). An avatar on another host falls back to the initials.

PRs: PLQ-880.

<a id="d165"></a>
## D165 (2026-12-23) The device token travels encrypted and only to the server it was paired with

Context: the security audit (PLQ-857, PLQ-874) found that `hive5-core` accepted an unencrypted `http://` server on any host, and that both the daemon and the desktop app sent the stored device token to whatever server address they were given.

Decision (engineering choice, for the owner to review in the pull request):

- `http://` and `ws://` are accepted only for a loopback, private or tailnet host, by the rule the desktop's VPS installer already had. `--insecure` on `hive5-core pair` and `hive5-core runner` accepts another address, for that address only. The app has no switch for it.
- The device token belongs to the origin (scheme, host, port) it was paired with. Another origin, also another address of the same server, needs a new pairing.
- Devices paired before this change keep working: a token without a recorded origin belongs to the server that is configured now, and the origin is recorded on the next use.

Consequences: a runner that was paired with an unencrypted public address stops connecting after the update until its owner moves to HTTPS or accepts it with `--insecure`; the reason is in the log and in `runner.status`. `docs/HIVE5-CORE.md` §10.1, `docs/RUNNER-VPS.md`.

PRs: PLQ-874.

<a id="d166"></a>
## D166 (2026-12-23) The desktop app asks in a native window before a terminal, a pairing or an SSH host

Context: the security audit (PLQ-857, PLQ-889) found that JavaScript in the app's main window could open a terminal, pair the computer with another server and trust an SSH host without the person seeing a prompt outside the web page. No way to run foreign JavaScript there is known; this limits the damage if one appears.

Decision (engineering choice, for the owner to review in the pull request): the Rust side asks with a native dialog, in the app language, before

- a terminal is started, or an existing terminal is taken over: once per folder in one app run. Typing works only into a terminal that passed this;
- a new device token is stored: every pairing. Settings of the current pairing do not ask;
- an SSH host key is trusted: the dialog shows the host and the fingerprint;
- commands run on an SSH host (runner or server installation, reading the setup token) that was not confirmed in this app run, for example one already in `~/.ssh/known_hosts`.

Consequences: one more click in these flows, next to the confirmation the web app already shows for a pairing and a host key. Approving an agent's tool call and cloning a repository from the app are unchanged. Files: `apps/desktop/src-tauri/src/confirm.rs`.

PRs: PLQ-889.

<a id="d150"></a>
## D150 (2026-12-23) A password sign-up needs the token of the invite

Context: PLQ-858. D134 let a password sign-up in on the same terms as a Google login: an allowlisted or invited address. Google proves that the person owns the mailbox, a password form does not. Whoever knew an invited address could take the invite, an administrator's included, and an allowlisted domain let anyone register. The owner decided on 2026-12-23.

Decision (supersedes the admission and account linking parts of D134):

- Every invite has a random single-use token. The server stores only its hash. The invite link carries the token, for the browser (`<server>/#invite=...`) and the app (`hive5://join?server=...#token=...`).
- A password sign-up needs the token of a valid invite for that address. The allowlist (`HIVE_ALLOWED_EMAILS`, `HIVE_ALLOWED_DOMAINS`) admits people through Google only.
- There is no sign-up while the server has no users. The first account comes from the setup token (D50) or an allowlisted Google login.
- Sign-up joins only the organization whose token it brings. A password sign-in does not accept invites by address either: it takes the token of the invite, so a person with a password who is invited again opens the link and signs in. Google and invites by address stay as in D41.
- The first Google login that links to an account with a password removes the password and signs out every session and API token of that account.
- Every refused sign-up gets the same answer, so it does not show whether an address is invited or has an account.
- Invites sent before this change have no token. They still work through Google; for a password an admin sends them again.

Consequences: migration 040 (`org_invites.token_hash`). The token is shown only when an invite is created or sent again, so the list of pending invites has "Send again" (new link, the previous one stops working) and no "Copy". Accounts that already exist keep working.

PRs: PLQ-858.

<a id="d153"></a>
## D153 (2026-12-23) Marketplace updates: installer or admin, and never wider access without the agent's owner

Context: D74 let every member update an installation someone else made. The author of an organization item could therefore publish a new version and apply it to another person's agent, with new instructions, skills, apps and a higher permission mode (PLQ-878). The owner decided on 2026-12-23. Narrows D74.

Decision:

- **Who updates.** Only the person who installed an item, or an organization admin, updates that installation: from the update button, by installing another version, or as a dependency of another item. When the installer has left the organization, only an admin.
- **An update does not widen an agent.** The new text and settings of the version are applied, but a higher permission mode, new skills and new apps wait for the agent's owner. The agent works with its old access until then. Only the owner decides (an admin only when the agent has no owner), in the app, never with an API token. Narrower access is applied at once. An agent item cannot change network access.
- **The same principle elsewhere.** An automation whose trigger, project or actions are changed by someone who is neither its owner nor an admin is turned off, and its owner turns it on again (narrowed by D154: an admin's change turns it off too). A workflow from the Marketplace belongs to its installer, so the first rule is enough. A skill grants nothing (D148). Organization guidelines are installed, updated, turned on or off and uninstalled by admins only (PLQ-860), because they are mandatory in every run.
- **Exception:** the built-in Guide (D107) is updated by the server from the Hive5 catalog and gets its new skills at once.

Consequences: migration 212 (`agents.pending_access`); no existing row changes. `POST /api/agents/:id/pending-access`. The events `marketplace.updated` and `marketplace.settings.updated` say who made the change (`updatedBy`). The files of an organization item are deleted with it and written again when they do not match its published version.

PRs: PLQ-878, PLQ-860.

<a id="d163"></a>
## D163 (2026-12-23) A sandboxed session never writes the CLI configuration of the device

Context: PLQ-861. Agent sessions got the device user's `~/.claude`, `~/.claude.json` and `~/.codex` read-write. Content an agent reads could make it plant hooks, MCP servers or permission rules there. Checked with Claude Code 2.1.357 against a local stand-in for the API: a planted `permissions.allow` rule lets a later session run the tool without asking (against D5 and D17), and a planted legacy `.config.json` starts its MCP server in the user's own CLI, outside any sandbox.

Decision (engineering choice, for the owner to review in the pull request): the session sees a config folder of its own. Conversations are shared read-write, the login is kept in step by the daemon, every other entry of the real folder is read-only, and what the CLI writes elsewhere stays in the session. The list names what is writable, not what is protected, so a config file added by a later CLI version is protected without a change here.

Consequences:

- Hooks, skills, plugins and settings of the user keep working in Hive5 sessions, but cannot be changed from one. A user hook that writes into `~/.claude` fails there.
- What a session changes in `~/.claude.json` is dropped.
- Conversation files stay writable, the auto memory in `~/.claude/projects` included: an agent can still leave text there that a later session reads. It carries no hooks or rules.
- Sessions without a sandbox and run-as sessions are not covered (`docs/HIVE5-CORE.md` §9.4).

PRs: PLQ-861.

<a id="d151"></a>
## D151 (2026-12-23) A personal API token never decides for a person or widens autonomy

Context: plans, accepted results, flow budgets, continued runs and agent decisions already refused a personal API token (D28, D35, D57). Tool approvals, autonomy levels, chain brakes, limit pauses, learning proposals and workflow gates and steps did not, so a script or an MCP client holding a member's token could record a decision that counts as a person's (PLQ-866). The owner was asked on 2026-12-23 whether to block it and chose "block it everywhere".

Decision: a personal API token (session client `api`) is refused (403) on every route that records a human decision or widens what agents may do without asking. Only a signed-in person in the Hive5 app decides.

- Human decisions: tool approvals and their "Always allow" rules, limit pauses and flow budgets, chain brakes, plans, result reviews, agent decisions, learning proposals, action proposals, worktree cleanups, answers to choice cards and decision requests, accepting or declining a handoff, memories waiting for a person and sharing an agent's memory with the team; in workflows the gate decision and its criteria, completing, reviewing and choosing in a step, and skipping a reviewer.
- Autonomy: autonomy levels, `autonomyLevel` when starting a run, chain limits, deleting a stop rule, the agent network policy, turning "Plan first" off for a channel or an agent, giving an agent wider permissions or network access (also when creating it), the worktree cleanup mode, gate rules, and removing or changing an approval gate of a workflow (also as an admin).
- A token still reads, starts runs, tasks and workflows, creates agents that ask first, and may narrow: revoke an "Always allow" rule, add a stop rule, cancel a run, lower an agent's permissions.
- An agent's gate opinion recorded by its owner stays open to tokens: it is input, never an approval (D5).

Consequences: one guard, `requirePersonInApp` (`apps/server/src/core/auth/guards.ts`, exported from the SDK), replaces the copies. Scripts that approve or raise autonomy through an API token stop working; there is no exception setting. The `/mcp` server has no deciding tools and `hive ask` uses a decision token that can only ask, so neither changes.

PRs: PLQ-866.

<a id="d155"></a>
## D155 (2026-12-23) Integrations and server-read repositories reach only public hosts and listed folders

Context: PLQ-872 and the policy question in PLQ-745. An org admin chooses the base URL of an integration and the source of a project repository, but the request or the read is made by the server. On a server with more than one organization that crosses the boundary between them.

Decision (option 1 of PLQ-745, for the owner to review in the pull request):

- Integrations connect only over https and only to public addresses. The server connects to the address it checked. Redirects to another host are refused.
- Git repositories the server fetches or pushes to follow the same address rule, over https or ssh. GitHub may redirect inside github.com (renamed repositories); other hosts may not redirect.
- `HIVE_INTEGRATIONS_ALLOWED_PRIVATE_HOSTS` lists the hosts of self-hosted services on a private network. Only the operator of the server can set it. A listed host may also use http.
- A repository given as a path or `file://` must be inside a folder of `HIVE_REPO_ROOTS`, checked after resolving symbolic links. Without the variable no folder is allowed, except on a development server that listens on and is opened at a loopback address, where every folder works as before.
- The data directory of the server is never a repository.

Consequences: after the upgrade a production server stops reading path and `file://` repositories, and integrations or repositories on private hosts stop working, until the operator sets the variables. The stored settings stay, the reason is shown at the repository or in the connection test, and code already indexed from a refused source is removed from the index. Repositories on devices are not affected: a device uses its own folder mapping.

PRs: PLQ-872.

<a id="d160"></a>
## D160 (2026-12-23) Remote A2A tasks and approval titles follow the run content rule

Context: PLQ-873. An admin could read the text and the answer of another person's remote A2A task, also when it came from a DM. A redacted approval kept its title, which is the command or the file path, and a lesson from a refusal copied that title into the agent's memory.

Decision: applies D11 and D66 to three places they did not reach.

- Only the person who sent a remote task reads its text, answer, artifacts, error and remote ids, whichever channel it came from. Admins get the state, the times and the source.
- A viewer without content access sees the tool name as the title of an approval, and no title for a question. The risk chips stay. Admins may still approve or reject.
- "Always allow" needs content access, because a rule pattern repeats the command.
- A lesson from a refusal names the tool instead of the title when the run belongs to a DM or group DM, or when the person who refused has no content access.

Consequences: `a2a/task-access.ts`, `redactApproval`, `lessonContent`. An admin decides on another person's request with the tool name and the risk only. Lessons saved before this change are not rewritten.

PRs: PLQ-873.

<a id="d157"></a>
## D157 (2026-12-23) A2A clients use tokens for one agent; general API tokens are phased out there

Context: PLQ-885. A partner's A2A client got a personal API token. That token opens the whole API as its owner, for every organization, for a year.

Decision (engineering choice, for the owner to review in the pull request):

- An A2A token belongs to one agent and one person. It works only on `/a2a/<organization>/<agent>`, never on `/api`, and lives at most 90 days.
- Any member may create one, as with API tokens before; the agent still acts for the token's owner (D9). A session of an API token cannot create one. Members see and revoke their own, admins all of the agent.
- The tokens end when the owner leaves the organization.
- Transition: general API tokens that were valid at the upgrade keep working on `/a2a` until they expire (at most a year) or are revoked, and each use is logged. General API tokens created later are refused there with a message that says what to create.

Consequences: migration 853, `a2a/tokens.ts`. A client that renews its general token must switch to an A2A token. Nothing stops working at the upgrade itself.

PRs: PLQ-885.

<a id="d152"></a>
## D152 (2026-12-23) An agent memory from anyone but the owner is a suggestion

Context: D10 says new agent memories are shared with the team, D16 says a lesson from anyone but the agent's owner is only a suggestion. The `remember` tool and the admin memory routes followed D10 alone, so anyone who may call an agent could add a note that later entered the owner's runs (PLQ-868). The owner was asked on 2026-12-23 and chose "a suggestion for the owner".

Decision: clarifies D10 through D16.

- A memory about the agent written in a run of the agent's owner, with the owner's authority, goes straight to the team memory, as before. From a run of anyone else, admins included, or a run without the owner's authority (for example an unattended start), it becomes an owner-only suggestion (tag `sugestia`): the owner is notified, and no run uses it until the owner accepts it.
- The memory routes with `agentId` follow the same rule. An admin who does not own the agent can suggest a new entry, a changed text or a removal; the team memory changes only when the owner accepts. The agent must belong to the organization of the request.
- In a DM the memory still waits for the person who asked, and nobody else sees it (D11, D66). "Save for the team" from someone who does not own the agent sends it to the owner as a suggestion.
- Memories enter the prompt and the `recall` tool as notes, not instructions.

Consequences: existing memories stay as they are. Migration 706 adds which entry a suggestion changes or removes. An agent without an owner collects suggestions nobody can accept until it gets an owner.

PRs: PLQ-868.

<a id="d156"></a>
## D156 (2026-12-23) A run without a working sandbox is refused unless the device's operator allows it

Context: PLQ-882. When the sandbox did not work, a device ran the job without it and only said so in the transcript. The network allowlist then bound only programs that honour the proxy variables, so a missing package on the device silently removed both protections. D53 left refusing to the `required` setting, which nothing switched on.

Decision (engineering choice, for the owner to review in the pull request; supersedes the sentence of D53 "When the sandbox does not work, the run says so (as today) and `required` refuses it"):

- `isolation.required` is true by default for every runner job and for every session in network mode `proxy`. Such a session does not start without a sandbox; the error says why and how to allow it. Other local sessions keep their default.
- Running without a sandbox stays possible, as an explicit choice of the person who runs the device: the switch in Settings → Devices → Sandbox, `isolation.sandbox: "none"` or `isolation.required: false` in the device's `config.json`. An explicit choice made earlier keeps working. An explicit `isolation.required: true` on the device, which `runner.sh` writes for a new runner, wins over the switch in Settings (PLQ-895).
- Windows has no Hive5 sandbox, so a Windows device refuses runs until its owner switches the sandbox off or moves it into WSL2. The device page and the refused run say so.
- Codex on macOS starts as before: it runs its commands in its own Seatbelt sandbox, which cannot be nested in ours.
- `runner.sh` does not install a new runner where bubblewrap does not work, unless it gets `--allow-unsandboxed` (or `HIVE5_ALLOW_UNSANDBOXED=1`, which also reaches it through `server.sh`). An existing runner is still upgraded and gets a warning.

Consequences: after the update, existing Windows devices and Linux devices without working bubblewrap refuse runs until their owner acts once. Devices with a working sandbox notice nothing. No migration.

PRs: `fix/plq-882-sandbox-required` (PLQ-882).

<a id="d158"></a>
## D158 (2026-12-23) Auto and prefix rules save questions, they are not isolation

Context: Auto (D32) let an agent write a script and run it without a question, and could not see where a `$VARIABLE` leads. A prefix rule (D25) such as `git grep …` also covered options that start another program (PLQ-888).

Decision (engineering choice, for the owner to review in the pull request):

- Auto and prefix rules look at the text of a command. They reduce questions and are **not** an isolation boundary: the sandbox and the separate user of the runner are. The level's description says so.
- **Auto asks** before: an interpreter or shell with a file or module, a program given by a path, `npx` and similar with a tool outside a short list of common project tools, options and environment variables that start another program, `git config` changes and git commands that run commands, `$` expansion, and paths it cannot read with certainty (`cd` without a folder, braces, escapes, the `.git` folder).
- **Auto still does not ask** for project tasks: package scripts, `make`, `cargo`, `go`, Gradle and Maven wrappers, test runners, linters, searches, `git status` / `diff` / `log` / `commit`. These run code the agent may have changed. Asking for each would make Auto the same as Ask.
- **Prefix rules** never cover options that start a program, write to another file or switch the project. There is no prefix for `tar`, `cp`, `tee`, `zip`, editors, pagers, debuggers, more interpreters, and `git submodule` / `bisect` / `difftool` / `mergetool`. The check runs at every use, so an existing rule of this kind asks again. Exact-command rules do not change.
- On a device, Claude agents without full access cannot read known credential files in the home directory (`~/.ssh`, `~/.gnupg`, cloud, registry and CLI login files), with the file tools or with `cat`.

Consequences: no migration. Symlinks inside the repository are not visible to the server, so Auto cannot recognize one that leads outside. Reading other files outside the working directory is still not asked about on a device without a sandbox.

The last two sentences are superseded for the file reading tools by D196.

PRs: PLQ-888.

<a id="d170"></a>
## D170 (2026-12-23) Only the payer continues work that stopped at a limit

Context: PLQ-894. An admin could continue a run paused at 95 % of somebody else's limit, a braked agent chain (D19) or a flow at its budget (D57), and so spend that person's limit. That contradicts D9, "the caller pays". The owner decided on 2026-12-23. Partly supersedes D19 and D57.

Decision:

- **Continuing** ("Continue now", "Resume after renewal", "Continue (+N)", and "Continue" after a restart) belongs only to the person whose limit pays. Not to an admin, and not to the person who started the agent when somebody else pays.
- **Stopping** stays as it was: an admin can cancel a paused run, stop a chain or end a flow, and the person who started the agent can cancel or hand off a paused run. A handoff needs the new payer's consent (D9).

Consequences: `403 onlyPayerContinues`. The cards show an admin only the ways to stop and name the person who can continue. When the payer has left, the work can only be stopped or handed off. No migration: open pauses follow the new rule.

PRs: PLQ-894.

<a id="d171"></a>
## D171 (2026-12-23) Failed sign-ins delay the client that made them, not the account

Context: PLQ-881. Ten failed sign-ins locked an e-mail for 15 minutes for everybody (D134), so anybody who knew an address could keep its owner out, even with the right password. The owner decided on 2026-12-23. Partly supersedes D134.

Decision:

- Failures count for the pair of e-mail and client address (an IPv6 /64 network counts as one client). The first 4 are free, then the wait is 5 s and doubles with every failure, up to 15 minutes. A successful sign-in or an hour without a failure clears it. Unknown e-mails count the same way, so the wait does not tell whether an account exists.
- During the wait that client is refused with the right password too; the owner of the account signs in from any other address without a wait.
- Wrong current passwords while changing the password (D161) count for the session, so a taken-over session cannot reset the wait by changing its address.
- The limit of 10 attempts a minute per client stays.

Consequences: there is no limit per account across addresses any more. Guessing from many addresses at once is slowed only per address; the minimum of 12 characters (D134) has to carry that. The server must see real client addresses (D159, `HIVE_TRUST_PROXY`): behind an untrusted proxy all its visitors are one client. No migration, the counters stay in memory.

PRs: PLQ-881.

<a id="d172"></a>
## D172 (2026-12-23) The engineering choices of the security audit are accepted

Context: the pull requests of the audit (PLQ-857) recorded D154 to D161, D163 and D165 to D169 as engineering choices for the owner to review.

Decision: the owner accepted all of them on 2026-12-23, as written.

Consequences: they are owner decisions like any other entry; changing one needs a new entry.

PRs: PLQ-894.

<a id="d173"></a>
## D173 (2026-12-26) Motion for things that move in space, CSS tokens for the rest

Context: the owner asked for a landing page and an app that feel more dynamic (PLQ-900). The D68 / D113 CSS tokens cover overlays and folds, but not an element that travels from one place to another.

Decision:
- `apps/web` uses the `motion` library (MIT) for spatial movement: a selection that slides to the chosen item (tabs, pill tabs, the rail and the section panel, through `SelectionMark` and `layoutId`), a chat message that arrives while the channel is open rising in, a kanban card flying to its new place when it moves without a drag, a count that rolls to its new value, and the content of a section rising in when the user moves to another section. Its springs live in one file, `apps/web/src/ui/springs.ts` (`follow`, `settle`, `soft`, `noBounce`); opacity and colour never use a spring.
- Overlays, folds and presses keep the CSS tokens and `usePresence` / `Collapse`.
- `MotionConfig reducedMotion="user"` wraps the app: under reduced motion nothing moves, only opacity changes briefly.
- The landing page stays without a framework: its sections fade and rise in once as they scroll into view (IntersectionObserver and CSS), and appear at once under reduced motion or without JavaScript.

Consequences: new spatial motion in the app imports `motion/react` and a spring from `@/ui`; no other animation library is added.

PRs: PLQ-900.

<a id="d174"></a>
## D174 (2026-12-23) Calmer screens: the rail and panel stay, repeated and secondary content folds away

Context: the owner found the interface overwhelming and asked for a friendlier, calmer one, with restraint like in Linear (PLQ-856). Asked about the shell, the owner chose to keep the icon rail and the section panel (D113) and to simplify what is in them. The status bar, the honey page buttons (D127) and the onboarding cards on Home stay.

Decision: a screen shows what a person needs for the next step; the rest is folded, in a "..." menu, in a tooltip or on the detail page. The details below are engineering choices for the owner to review in the pull request.

- Nothing is said twice. The panel's "+" is hidden where the page has its own create button, and the breadcrumb shows only on detail pages or with the panel collapsed.
- A closed fold names every value that is not the default. Who pays (D9), a request waiting for a person, gate decisions (D5, D7), errors and blocked states are never folded away.
- Lists show a name and one line. Version, tags, model, step counts and the Hive5 publisher are on the detail page or in the row's menu.
- Settings groups fold; Tasks has one "Filter" button; the chat filters are one menu.
- The agent page keeps the field, Plan, the autonomy level, the model and Delegate in view; "Wait for me", the device, Decide and report and the network are under "Options" (refines D84 and D87).
- The Automations side panel lists the automations only on an automation's own page, because the list page already shows them; templates fold into one row once there are automations (supersedes D117 point 2).
- Install and Update on Marketplace cards are secondary buttons (one primary per surface); the item's page keeps the honey one.

Consequences: `docs/DESIGN.md` (Shell, Page header, search and filter row, Kanban boards, agent page, run pages, composer). Web only: no API, database or permission change.

PRs: `feat/plq-856-ui-simplify` (PLQ-856).

<a id="d175"></a>
## D175 (2026-12-27) RUSTSEC-2026-0724 is accepted for zbus 5 until the Tauri plugins move to zbus 6

Context: RUSTSEC-2026-0724 (zbus stops reading from D-Bus after a header field it does not know) is fixed only in zbus 6.9. `tauri-plugin-notification`, `tauri-plugin-opener` and `tauri-plugin-single-instance` require zbus `^5`, and there is no fixed 5.x release. The desktop app is a session-bus client on Linux: a local peer could cut it off from the bus until it restarts (notifications and single-instance stop working).

Decision: the owner accepted the advisory for zbus 5 on 2026-12-27. `deny.toml` ignores it with the reason; zbus 6 is updated to 6.9.

Consequences: the exception is removed as soon as the three plugins depend on zbus 6. It is the only advisory exception; any other one needs its own decision.

PRs: PLQ-901.

Ended 2026-12-30: zbus 5.19.2 has the fix, so the exception is removed (PLQ-982).

<a id="d176"></a>
## D176 (2026-12-28) A step blocked on the payer waits in "Needs you" for the payer, who alone tries it again

Context: PLQ-903. A workflow step blocked because the payer has no account, limit or device was missing from "Needs you", and its run page offered only "Hand off…". These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision:

- The step is a `workflow_blocked` decision for its payer only (after a handoff: the executor). The person who started the run and admins do not get it when somebody else pays.
- It offers the fix that applies (connect an account, add a device, open the devices), "Try again" and "Hand off…". Hive5 does not retry by itself when the cause disappears.
- "Try again" belongs only to the payer (extends D170: it spends their limit) and needs the app, not an API token (D151). "Hand off…" stays with the person who started the run, the acting user and admins (D9).

Consequences: `POST /api/workflows/runs/:runId/steps/:nodeId/retry-payer`. Steps held for a device by an automatic start (`runnerHold`) are not part of it. No migration: steps blocked before the change appear too.

Superseded in part by D190: a `runnerHold` step that needs a person is listed too.

PRs: `fix/plq-903-needs-you-payer-blocked` (PLQ-903).

<a id="d177"></a>
## D177 (2026-12-28) One count for "waiting for you", one setup card on Home

Context: PLQ-905. Home showed two setup cards above "Needs you", and the status bar said "N waiting for you" and "2 times for you" with numbers that did not match Home. These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision:

- "Waiting for you" is one number: `waitingDecisions` in `@hive/contracts`, every dashboard decision except mentions and direct messages (a `workflow_blocked` step, D176, counts). Home, the "Needs you" page, the status bar and ⌘J use it. They all follow the project picked in the panel, so the numbers are equal.
- Agents that wait for a person are counted separately and worded so, because the person may be somebody else.
- The other counters keep their numbers and say what they count (`NavItem.badgeLabel`, `NavView.countLabel`). The Inbox and its bell still count unread items and open decisions together (D62) and say both.
- "To read" on Home is called "Unanswered messages" and links to Chat, because the Inbox has no chat messages (D133).
- "First steps" and "Add a device to run agents" are one card: the device is the first step, and hiding the card hides both while there is no device. Somebody whose first steps are hidden or over, but who has no device, gets the same card with only the device. The card stays on Home (D174): under "Needs you" when something waits there, otherwise above it.
- The "Needs you" page has its heading once, as the page title.

Consequences: `AddDeviceCard` is replaced by the `useDeviceSetup` contribution of the runners module. `docs/DESIGN.md` (Shell, Dashboard widgets). No API, database or permission change.

PRs: `feat/plq-905-home-counters` (PLQ-905).

<a id="d178"></a>
## D178 (2026-12-28) A prebuilt server image is published, without Anthropic's proprietary packages

Context: D43 said the project publishes no prebuilt Docker image, because it would redistribute the Claude Agent SDK and the Claude Code CLI. The release workflow has published `ghcr.io/mateuszpalak/hive5-server` since 0.1.0, and on 2026-12-28 its `latest` image contained both packages with their `claude` binaries (PLQ-922).

Decision: on 2026-12-28 the owner chose to take the current image out of public view and to publish a new one without the Claude Code CLI and the Claude Agent SDK. This supersedes the "publishes no prebuilt Docker image" point of D43; the rest of D43 stays. GitHub cannot make a public package private again, so the owner deletes the old image.

Engineering choices, for the owner to review:

- The server only reads the Claude plugin's model list and checks that the plugin loads; logins, limits and runs come from devices (D60, D146). The Claude plugin 0.1.1 therefore loads the SDK on demand, and the SDK is a dev dependency of `apps/server`. The plugin's session code stays, because the provider plugin interface requires it.
- The image build does not download the SDK in any stage.
- `scripts/check-server-image.ts` reads every layer of the built image, fails on either package or on a `claude` binary, and loads the newest version of every plugin inside the image. It runs in `ci.yml` and, before the sign-in to the registry and the push, in `release.yml` on both platforms.

Consequences: an organization that still has the Claude plugin 0.1.0 installed uses 0.1.1 on the new image, because 0.1.0 (immutable) cannot load there; the server logs one warning at startup until an admin updates it. `NOTICE`, `README.md` and `docs/SELF-HOSTING.md` say what the image contains.

PRs: PLQ-922.

<a id="d179"></a>
## D179 (2026-12-28) The workflow run page opens on the result and the next action; the diagram is its second view

Context: PLQ-906. The diagram filled the run page on a desktop and came first on a phone, a blocked step showed raw JSON with ids, and loop lines and their labels overlapped. These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision:

- The page has two views, "Overview" (default) and "Diagram" (`?view=diagram`). Overview is one column: what happens now with the decision or the fix, the result so far with the documents, the steps.
- One item that needs attention is open at a time, the viewer's own first; the others are rows with their reason and "Show". The page does not switch while the open item still waits, so an approval always goes to the gate the person is looking at (D7, D17).
- `?gate=<step>` opens Overview on that decision, or that step in the list when nothing waits there.
- Each agent step names who pays. After an accepted handoff that is the executor, so the run view carries `stepPayers`; people who only see the status of the run do not get it (D66).
- Raw input, output and logs are named folds; ids appear only inside them. Who pays, waiting requests, errors and blocked states are never folded (D174).
- On the run diagram each loop has its own lane beside the steps and its label sits on that lane. The editor keeps its own drawing. The step panel stays only next to the diagram (D61).

Consequences: `docs/DESIGN.md` (Run pages). One optional field in the run view, no migration, no new route, no permission change.

PRs: `feat/plq-906-run-page` (PLQ-906).

<a id="d180"></a>
## D180 (2026-12-28) GitHub triggers for checks, reviews and conflicts: once per commit, and never on an automation's own work

Context: automations reacted only to `pull_request.*`, so a red CI, a review or a merge conflict could not start anything (PLQ-907). These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision: the GitHub app gets four triggers: `checks.finished`, `review.submitted`, `review_comment.created` and `merge_conflict.found`.

- The names are outside `pull_request.*`, so an existing automation for any pull request event does not start on more events than before.
- `checks.finished` starts once per head commit and conclusion (`success` or `failure`), after every check run and commit status of the commit has ended. A delivery about an older commit starts nothing. Repeating the checks on the same commit with the same conclusion does not start again.
- The comments of one review start `review_comment.created` once, with the review id.
- GitHub sends no event for a conflict and works out `mergeable` late. Hive5 asks only after a pull request was opened, reopened, edited or got commits, and after a push to a branch: then for at most 30 open pull requests into that branch, the most recently updated first, at most four times over about 90 seconds. Nothing is polled in between.
- Loop guard. Comments and reviews written through the Hive5 GitHub tools carry a hidden marker and start nothing. An automation that can change code (an agent, a workflow, a task that starts a workflow) does not start on a commit made while work that this kind of trigger started on the same pull request was going on, by any automation, nor on a review by the pull request's author or the connected account in that time. One automation starts at most 5 times for one pull request in 24 hours. A skipped start is in the run history with the reason.
- A missing webhook event, permission or app version is shown in Settings, Integrations and at the trigger.

Consequences: the guard compares commit and work times, because an agent pushes with a person's git account and GitHub cannot tell them apart. Whoever makes a commit sets its date, so the limit of 5 starts is what always stops a loop. A person's push during that work is therefore skipped too. A fix loop (PLQ-908) needs its own attempt counter, because these triggers deliberately do not repeat on an agent's push. The payload grants no authority (D5) and the automation's author pays (D9, D154).

PRs: `feat/plq-907-github-triggers` (PLQ-907).

<a id="d182"></a>
## D182 (2026-12-28) A project environment runs on a device only after its owner allowed exactly these commands

Context: PLQ-911. Agents working on a task need the application installed and running next to them, on the payer's device (D60). The commands are project settings, but they run on other people's computers. These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision:

- Project admins set, per repository, a setup command, a start command, a port, a health check path and the names of variables. Every member can read them. Nothing in the repository sets or replaces a command.
- Each person allows the exact commands for their own devices (Settings, Devices). The consent is bound to a fingerprint of all fields: after any edit nothing runs on that person's devices until they allow the new version, not even for the admin who made the edit. Editing and allowing need a person in the app, not an API token (extends D151).
- The consent does not replace the autonomy level: in "ask first" each command still asks in each run, "read only" runs nothing.
- The environment runs in the run's workspace, sandbox and network rules (D53, D156), as sessions of the daemon that the device owner sees. It ends with the run.
- Values stay on the device (`hive5-core env set`). Hive5 knows names only and removes the values from the output it shows.
- It starts only for runs that work on a task in a repository, and never in a direct message (D11): a chat answer does not install dependencies.
- A run never fails because of its environment. The run page says why there is none, also when the device's Hive5 is too old.

Consequences: migration 830 (`runner_repo_environments`, `runner_environment_consents`, `runner_run_environments`); runner feature and daemon capability `environments`; `docs/HIVE5-CORE.md` §20. `RunnersService.runEnvironment(runId)` is the way for other modules to ask whether the application is ready and where.

PRs: `feat/plq-911-project-environments` (PLQ-911).

<a id="d183"></a>
## D183 (2026-12-28) The Agents page starts with the work: waiting for a person, working, stuck, then the catalog

Context: PLQ-916. The Agents page was a catalog with status dots; it did not say what an agent was doing, for how long, who paid or why it had stopped. These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision:

- One row per run, so an agent with two tasks has two rows. A row shows the agent, the state as a word in a chip, the task, how long it has run and who pays (D9, D174).
- **Waiting for a person**: the agent asked something and cannot go on without the answer (an approval, a plan, a question). It is the only amber state (D113); it reads "Waiting for you" when the answer is mine, and those rows come first.
- **Working**: running, or queued on a device that is busy.
- **Stuck**: the run cannot go on and nobody was asked a question: no device is available, it is paused (limit, server restart, the autonomy brake), or it failed in the last 24 hours. A failure disappears once I have opened it or the same person has started that agent again.
- Everybody sees this page as a plain member. Work in a DM, a group DM or a private channel, and runs somebody started directly, are left out completely for people who cannot read them, admins and the agent's owner included (D11, D66). Task, workflow, automation and public channel work of others shows its kind, state and payer, without the title or the detailed reason.
- An agent that is busy only with work I cannot see stays in the catalog without any hint. For that reason catalog cards have no status dot.

Consequences: `GET /api/agents/work`, refreshed by the existing WebSocket events, without polling. No migration. The organization-wide agent status elsewhere (agent page, chat sidebar, status bar, Dashboard) is unchanged.

PRs: `feat/plq-916-agents-at-work` (PLQ-916).

<a id="d184"></a>
## D184 (2026-12-28) An agent may bring its own pull request to green: per person and project, off by default, three attempts

Context: PLQ-908. After a pull request by an agent, failed checks, requested changes and conflicts went back to a person. D180 does not repeat its triggers on an agent's own push, on purpose. These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision:

- **Consent.** The switch belongs to a person in a project (Settings, "Pull request fixes", for every member; admins see it in the project settings too) and is off (D18). It covers only pull requests whose original run that person paid for, so nobody switches on spending for somebody else, admins included. The project shows who switched it on. Only the person in the app changes it, not an API token (D151).
- **Which pull requests.** The head commit must be one Hive5 recorded: the commit a run ended on after making commits, or an accepted result Hive5 pushed (D28). The commit date must lie within the run, the branch must be in the same repository, not a fork, the base or the default branch. Nothing written in the pull request counts. Pull requests from before the upgrade are not recognised.
- **Whose feedback.** Finished failed checks, conflicts, and "Request changes" reviews by someone with write access, asked from GitHub before each run. Plain comments start nothing.
- **Untrusted input (D5).** Logs and comments are quoted as data. A log is cut to its end (6000 characters, three logs), text that looks like a secret is hidden, and it goes only into the prompt of the run. The run has webhook provenance: no owner authority, so its tools ask as the agent's autonomy level says.
- **Paying (D9).** The payer of the original run pays. A run that cannot start asks a person; no other account is tried. The brake of D19 applies to all attempts of one pull request (6 runs or 15 % of the 5-hour window), and the run waits for the device like a workflow step (D99).
- **Attempts.** 3 by default, 1 to 5 to choose. They are counted in the database when an attempt is claimed, so a restart or two events at once cannot start a second one.
- **A person's push stops it.** A head commit is the agent's only if the attempt's own run ended on it, it follows the previous one and nothing else was pushed meanwhile. Otherwise the fixes stop or ask a person.
- **Never** a push to the default branch, a force-push, a merge (D58) or a weakened test. The prompt says so; Hive5 detects a rewritten branch and an unknown commit, and links the changes of each attempt for a person to check.
- **The end.** Each item ends as fixed, dismissed with a reason, or needs a person. When attempts run out, or an item is dismissed or needs a person, the payer gets one "Needs you" item and closes it. The agent's own words are shown to the payer only, and the fixes of a private run only to people who may read that run (D11).
- **One worker for each pull request.** While the fixes handle a pull request, an automation that can change code is skipped for that feedback, with the reason in its history. The fixes wait while automation work on the pull request is going on.

Consequences: migrations 293 (`agent_runs.start_head`, `end_head`) and 635. The GitHub token needs read access to Actions (logs) and Metadata (permission of a reviewer); without Actions the agent gets the names of the checks only. Hive5 cannot prevent a push that the agent's git account may make: branch protection on GitHub does. Weakened tests are not detected, only shown. A person's commit that the agent pulls during an attempt and ends on cannot be told from its own; the attempt limit still holds.

PRs: `feat/plq-908-fix-to-green` (PLQ-908).

<a id="d185"></a>
## D185 (2026-12-28) The release gate opens with an evidence pack; an agent's word is a claim, never proof

Context: PLQ-910. QA returned a Markdown report and one `passed`, so a person at the release gate could not see which acceptance criterion was checked, by whom and on which code. These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision:

- A workflow turns it on with `evidence: { "criteria": "prd" }` on the agent step that checks the result and on the gate. Without the setting nothing changes. A change of the setting on a gate is protected like its other rules.
- The criteria come from the document version the latest approved gate required. A later unapproved edit is announced and not used. Criteria that a newer approved version removed or reworded, and entries that match nothing, stay visible.
- A criterion is **proven** only by a person, or by a CI check that the approved document names (`(CI: check name)`) and that ran on exactly the files of the current result version. An agent's "proven" with a proof is **the agent's claim**, without one it is **not checked**. A failed CI check always wins; an agent's failure wins until a person decides after it. No answer is "not checked".
- An entry belongs to one result version (D28) and one attempt of its step. After a newer version or attempt it is outdated and does not count.
- "Command run by the device" exists as a source but nothing produces it yet: the exit code an agent reports can be made up. It needs a command that the server asks the device to run outside the agent's session, with the exit code and the commit recorded by the daemon.
- The pack informs the decision. It neither approves nor blocks a gate, and says so (D5, D7). Order on the gate: evidence, changes, risks, decision.
- Only participants of the run read the pack and its files or add proof (D11, D66); adding needs a person in the app (D151). Files: images, MP4, WebM, PDF, text, 25 MB each, 100 for a run. Agents cannot attach files yet.

Consequences: migration 535, three routes under `/api/workflows/runs/:runId/evidence`, `WorkflowsService.evidencePack`. Catalog: `feature-delivery`, `qa-tester` and `test-strategy` 0.1.1 (0.1.x, so `^0.1.0` of other workflows still matches).

PRs: `feat/plq-910-evidence-pack` (PLQ-910).

<a id="d186"></a>
## D186 (2026-12-28) Factory results: what counts, from when, and who sees it

Context: PLQ-918 asks for time and cost per merged pull request, first-time acceptance, rework and the time spent waiting for a person. Merges, rework rounds and the link between a run and its pull request were not recorded. These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision:

- **Unit.** A pull request with at least one workflow run that opened it, worked on its branch or belongs to the same flow. A run started for a finished pull request (a review) adds its cost and rework, but does not make the pull request count or start its clock. Agent runs outside workflows are not counted.
- **Period.** A pull request belongs to the period in which it ended (merged or closed on GitHub). Periods are 7, 30, 90 and 365 days, at most 366; days start at midnight in the viewer's time zone.
- **Start to merge.** From the start of the first such run to the merge time GitHub gives. Median.
- **Cost.** The whole agent usage of all linked runs, split evenly when a run is linked to several pull requests. Median, "≥" when a part has no price. On a subscription it is an estimate, not money spent.
- **Rework round.** A person rejects at a gate, changes a decision or asks to revise a result, or a check in the workflow sends an agent back. Technical retries and waiting for a limit or a device are not rework.
- **Accepted the first time.** Merged without a round of rework, out of the pull requests that ended. Closed without merging counts as not accepted; open is not counted yet, only shown.
- **Waiting for a person.** Gates, human tasks, decisions, manual reviews and tool approvals between start and merge, overlaps once. Review on GitHub, limits and devices are not in it. Median.
- **Honest numbers.** Medians with the count beside them; a percentage only from 10 pull requests on, before that "3 of 4". Nothing is filled in for the past: recording starts with the migration, and rework and waiting are left out for a pull request whose work began earlier.
- **Merge time** comes from the GitHub API with the integration's token: after a webhook at once, otherwise by a check every 10 minutes that slows down for older pull requests. A pull request opened by an agent itself (not by a workflow's `github.create_pr`) is found only through the webhook.
- **Who sees what (D11, D66).** A member's numbers cover pull requests whose linked runs they may all read. An admin's cover the organization, except pull requests with a run from a DM or a private channel the admin cannot read: they are left out under every filter, and one constant sentence says so without a number. The list behind a number shows only readable runs and says how many it hides. No figures per person.
- **Place.** A "Results" view in Workflows: six rows with their definitions, no new dashboard or chart (D174).

Consequences: tables `workflow_pull_requests`, `workflow_pull_request_runs`, `workflow_rework_rounds`, `workflow_results_start` (migration 540) and three indexes (292); `HIVE_WORKFLOW_PULL_REQUEST_CHECK_MS`. A new cause of rework (the automatic fix loop, PLQ-908) is one more value in `REWORK_CAUSES` and one `recordRework` call.

PRs: `feat/plq-918-factory-results` (PLQ-918).

<a id="d187"></a>
## D187 (2026-12-28) Repository readiness says only what a program checked, and a person starts every fix

Context: PLQ-919. Agents lose time in repositories without instructions, tests or working commands, and nobody sees why. These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision:

- Seven checks per repository, in the project settings: instructions for agents, setup and start commands, tests, linter, type checks, CI, a protected default branch.
- Three answers: "In place", "To fix", "Not checked". Whatever could not be read, or was read only in part, is "Not checked", never missing. There is no score, only the three counts, and nothing in Hive5 depends on them.
- Nothing from the repository runs. For tests, linter, type checks and CI "In place" means that a command or a configuration file was found, not that it passes. The report shows paths and script names, never contents.
- Setup and start commands come only from the project environment (D182). They are in place after a run whose application became ready with exactly the current commands, and to fix after such a run in which a command failed. Entered but untried commands are "Not checked". A refused approval or a device problem says nothing about them.
- Files are read from GitHub with the token of the GitHub app, or from a server folder allowed by `HIVE_REPO_ROOTS` (D155). Other hosts and folders that only a device has are "Not checked": devices get no new way to read repositories.
- An organization admin starts a check, as with syncing the code index. Every member may read the report over the API, but its only screen, the project settings, is open to admins today. There is no schedule. The last ten reports of a repository are kept, and the newest is compared with the one before.
- "Fix it" creates one ordinary unassigned task per repository and check, for any member. It starts nothing (D18, D19): a person assigns it, and the usual payer rules apply (D9). Its text is fixed and contains nothing read from the repository.

Consequences: module `readiness`, migrations 840 (`runner_run_environments`: fingerprint and outcome; earlier runs do not count) and 900 (`readiness_reports`). `RunnersService.environmentTrial`, `GithubService.defaultBranchHead`, `listFiles` and `readBlob`.

PRs: `feat/plq-919-repo-readiness` (PLQ-919).

<a id="d188"></a>
## D188 (2026-12-28) A person merges a run's pull request from Hive5; nothing else can

Context: PLQ-909. After the release gate a person had to go to GitHub to merge and then come back to finish the "Deploy" step. These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision:

- **Only a click in the app (D5, D7, D58, D151).** One route merges, and it needs a signed-in browser or desktop session. A personal API token gets 403. The merge is not on `ctx.services.workflows`, and no tool, app action, workflow step, automation, MCP or A2A path calls it. No auto-merge and no merge queue.
- **Who.** An organization admin or owner who may read the run (D11, D66). They already control the GitHub token, so nobody gets a new right. Projects have no roles of their own. Members who may read the run see the state and why they cannot merge.
- **Which pull request.** One that Hive5 itself recorded for the run: opened by its `github.create_pr` step, or on the branch of one of its agent runs. The browser names Hive5's own record, never a repository or a number. Links in agent output and results a person typed in do not count. The repository must belong to the run's project; forks are refused.
- **Exactly what the person saw.** The full head commit is in the confirmation and goes to GitHub with the merge. If the head moved, nothing is merged. A commit newer than the last approved gate gives a warning.
- **Not a way around a gate.** Refused while a gate of the run waits, is still ahead or was not passed; while another active run on the same pull request has an open gate (without naming that run); and from an older run when the work has a newer one. A gate placed after the "Deploy" step blocks too: the safe reading.
- **Not a way around GitHub's rules.** Hive5 merges only when GitHub reports the pull request as mergeable. A pull request that is blocked by branch protection, behind, in conflict, a draft or still being checked is refused before GitHub is asked, because a token of a GitHub admin could otherwise bypass the rules. Checks that failed but are not required are shown and the person decides.
- **Whose name.** GitHub shows the account of the connected token. The confirmation says so and names it. Hive5 records the person in `workflow_merges`, on the run and in the audit log (`workflow.pull_request.merged`, `workflow.pull_request.merge_refused`). The person's name is not sent to GitHub.
- **Wider token, opt-in.** Merging needs *Contents: write* and *Pull requests: write*. Without them everything else works and the card says what is missing.
- **Once.** The request is recorded before GitHub is asked. A second click finds the merge. A lost answer is never shown as merged; the next look at GitHub settles it, and credits the person only when the same commit was merged by the token's account.
- **The "Deploy" step** is completed only when the person ticks it in the confirmation (off by default: the step may ask for more than the merge).

Consequences: migration 550 (`workflow_merges`), `GithubService.merges`, `AgentsUsageService.workflowRunBranches`, event `workflow.pull_request.changed`. A pull request that an agent opened itself is now also found without a webhook when somebody opens the run or its task (extends D186).

PRs: `feat/plq-909-merge-by-person` (PLQ-909).

## D192 (2026-12-28) The stage of a task is read from its workflow and pull request, never typed

Context: PLQ-914. A task with a workflow said "In progress" and little else. To learn whether it was being planned, reviewed or merged, a person had to open the run. A workflow is a graph with free-form nodes, so the stages need a fixed reading. These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision:

- **Six stages:** Plan, Build, Review, QA, PR, Deploy. One pure function (`workflows/stages/stages.ts`) decides them for the task and for the board. Nobody can set a stage, and agent text, node names and results are never read for it.
- **Which node is which stage.** From the node's settings only:
  - an agent step with evidence criteria (D185), or the catalog agent `qa-tester`: QA;
  - an agent step with reviewers or an author step, or `code-reviewer`: Review;
  - `product-discovery`, `tech-planner`, `bug-triager`: Plan; `implementer`: Build;
  - the action `github.create_pr`: PR; an action or a human task with the id `deploy`: Deploy (the id D188 uses);
  - a gate or a decision belongs to the stage of the work before it, only when all that work has one and the same stage.
- **No guessing.** Any other node has no stage. When such a step is the one that waits, failed or works, the card says so without a stage name. A stage the workflow does not have is not shown. A workflow with no known stage and no pull request shows no strip.
- **State of a stage.** The most important state of its steps: waiting for a person, failed, stopped, blocked, in progress, done, not started, skipped. The PR stage takes the state of the pull requests recorded for the run (D186, D188): open, else merged, else closed. A pull request that only started the run does not count.
- **Which run counts.** A revision replaces the runs before it in its flow, unless it was cancelled. Among flows: an active run, then a finished one, then a cancelled one; the newest first.
- **What waits is at the top of the task,** from every active run of the task, with a link to the place where it is decided. Nothing is decided on the task (D7).
- **Who sees what (D9, D11, D66).** Every member of the organization sees the stages and that something waits. The kind and name of the waiting step, the result and the evidence are for people who may read the run; anyone else, admins included, gets a generic row. The server leaves the text out. The cost counts only agent runs whose usage the viewer may see and says how many it left out.
- **Context rows** show the title of a message only to people who may read its channel, and of a document only to people who may read it. Otherwise the row keeps its generic name.

Consequences: no migration. The board asks once per project (`GET /api/workflows/projects/:projectId/task-stages`), with a fixed number of queries. A team with its own agents under other names sees only the stages that the rules above can prove; a stage setting on the node would be the next step.

PRs: `feat/plq-914-task-page` (PLQ-914).

<a id="d190"></a>
## D190 (2026-12-28) "Needs you" is a work screen: what blocks the most work first, details read-only beside the list

Context: PLQ-915. "Needs you" was a flat list, newest first, and a person had to open every item to learn what it was about. These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision:

- **Groups by what the person does.** Decide (gates, tool approvals, plans, handoffs, instruction proposals), Unblock (blocked steps, human tasks, limit pauses, chain brakes, flow budgets), Review (steps to check by hand, pull request fixes that gave up), Answer (choices).
- **Order.** Inside a group: what blocks the most work, then what waits the longest. The group with the most blocking item comes first; equal groups keep the order above. Home, this screen and ⌘J use the same order; the count stays `waitingDecisions` (D177).
- **"Blocks" is a count of steps.** A workflow item blocks its own step and every unfinished step after it in the same run, following the way forward (not a loop back after a rejection, not the end node). On a branch it counts every step that could still run. Any other item counts 1, an instruction proposal 0. The row says "N more steps wait for this". A tool approval inside a workflow step counts 1, because the agents module does not know the workflow.
- **The details only show (D7).** What is asked, who pays, the evidence, the newest result as a diff, the risks, the documents. Nothing is decided there: "Open and decide" leads to the run page. The quick answers the list already had stay in the list, no kind got a new one.
- **Privacy (D11, D66).** The details read the same endpoints as the run pages, so the server decides what the viewer may see. An admin who is not in the run no longer gets the reason of a step to check by hand from the dashboard.
- **Steps without a device** (`runnerHold`) are listed for their payer when they need a person, with "Open" only. A step that merely waits for an offline device resumes by itself and is not listed.
- **Coming back.** Opening an item from this screen leaves a note in that browser history entry. When the person answers there and the item no longer waits, they go to the next item. Without the note (a link, ⌘J, Home, a notification), after somebody else's decision, or while the item still waits (a second vote), nobody is moved. Choices are answered in the conversation and the person stays there.
- **Keys.** J / K or arrows, O or Enter. Not while typing, with a modifier, in a dialog or menu; Enter and arrows stay with a focused button. Below 1024 px the list and the details are two screens.

Consequences: optional `DashboardDecision.blocks`; slots `dashboard.decision.details` and `workflow.run.diff`. The Inbox shows the added `runnerHold` steps like every other decision; its counter and order did not change (D62).

PRs: `feat/plq-915-needs-you-screen` (PLQ-915).

<a id="d191"></a>
## D191 (2026-12-28) Work stream: an approved plan runs as ordinary workflow runs, and a dependent task waits for the merge

Context: PLQ-917 asks for a goal split into dependent tasks that agents carry out in parallel after a person approves the split. These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision:

- **No new engine.** A stream only decides what may start. Planning and every task are ordinary workflow runs of two workflows Hive5 keeps for this (hidden, not startable or editable by hand), and every task is a task on the board. Device queue (D99), account limits (D170) and the chain brake (D19) apply as to any run.
- **Approval (D5, D7).** An agent only proposes. A person approves one exact version of the plan (number and hash of its content) on the stream page; the dashboard and notifications only link there. Any change, by a person or by an agent, is a new version that needs a new approval, and nothing new starts meanwhile. API tokens cannot approve.
- **Who pays (D9).** The person who created the stream starts every run, so `resolveRunPayer` names them; nobody else can approve, resume, raise a limit or retry, administrators included. An administrator may pause or cancel.
- **The plan is untrusted.** At most 20 tasks with bounded texts; circles, unknown dependencies, repositories outside the project and agents the person may not use are refused, when the plan arrives and again at the approval. Started tasks cannot be changed or removed by a new plan.
- **Branches.** Every task gets its own branch, a new one for every attempt. A dependent task starts only when the pull requests before it are merged into the default branch, and starts from that branch. Starting on top of an unmerged branch was rejected: a review that changes the first pull request would rework or silently break everything above it. The price is waiting for a review. Hive5 never merges (D58).
- **What counts as done.** GitHub says that the pull request is merged; the agent's word is not enough. It must come from the assigned branch of the repository into its default branch. Where Hive5 cannot see merges, the payer marks the task as done. In a project without repositories a task is done when its run succeeds.
- **Budget.** The estimated cost in USD of all runs of the stream, planning, retries and revisions included, plus a limit on the number of starts for runs without a price. When either is used up nothing new starts; running tasks finish, so the total can be higher than the budget.
- **Failure.** A failed task holds only the tasks that depend on it. The payer retries it, changes it or marks it as done. Pause stops new starts only; cancel also stops the running agents and leaves branches and pull requests.
- **Who sees it (D11, D66).** The payer sees everything. Other members of the organization, administrators included, see the title, status, payer and counts, not the plan or the pull requests. A task that has started is an ordinary task on the project board, so the people who see the board see it there.

Consequences: migration 560 (`workflow_streams`, `workflow_stream_plans`, `workflow_stream_tasks`, `workflows.builtin`), routes under `/api/workflows/streams`, event `workflow.stream.changed`, dashboard decision `work_stream`. A merge is noticed through the GitHub webhook or the periodic check of D186, so without a webhook a dependent task may start some minutes later.

PRs: `feat/plq-917-work-stream` (PLQ-917).

<a id="d189"></a>
## D189 (2026-12-28) An agent may look at the running application in an empty browser; its screenshots are a claim

Context: PLQ-912. An agent had no way to look at a user interface, and nobody saw a change before the release gate without starting the application. The browser runs on the computer of the person who pays. These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision:

- **Off by default, per project environment.** Project admins switch "Browser checks" on (D182). The switch is part of the fingerprint: turning it on asks every device owner again, and consents given earlier stay valid for environments without it. Every check verifies the consent again.
- **Whose browser.** An installed Chrome, Chromium, Edge or Brave, headless, with a new empty profile per check that is removed afterwards. Hive5 does not bundle or download one and never uses a person's profile or running browser.
- **What it reaches.** The address of that run's application and what the run's network rules allow (D156). A proxy of the daemon enforces this below the page. The agent sends steps and gets results; it never gets a DevTools address.
- **What the agent gets.** One tool, `browser_check`, with open, click, type, press, wait and screenshot, for desktop and phone width. It follows the autonomy level like any tool that acts. Page content is marked as data.
- **Evidence.** Screenshots, console errors and failed requests appear next to the criterion the agent names, before and after a change, marked as attached by the agent and visible to run participants only (D66, D11). They support a claim and never prove a criterion (D185). A step keeps its last check per criterion, phase and screen size; agents may attach 60 files per run.
- **Not checked.** Without a browser, a ready application, a consent or a new enough device the criterion says "Not checked" with the reason, even when the agent calls it proven. A person or the named CI check can still prove it.

Consequences: migrations 845 (`runner_repo_environments.browser`) and 555 (`workflow_browser_checks`, `workflow_evidence_files.agent_run_id`); runner feature and daemon capability `browser`; `docs/HIVE5-CORE.md` §21; `ToolResult.images` in the plugin SDK; `qa-tester` 0.1.2. Windows devices answer "not checked" for now. A live preview for people is PLQ-913.

PRs: `feat/plq-912-browser-qa` (PLQ-912).

<a id="d193"></a>
## D193 (2026-12-28) After a deploy: healthy, regression or not certain, from Sentry

Context: PLQ-920. After a merge nobody in Hive5 could see whether the change made things worse. These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision:

- **A merge is not a deploy.** A deploy is known only from Sentry: a release made after the merge that contains the merge commit (its name has the commit, its last commit is the commit, or its list of commits has it) and a deploy of that release to the project's environment, finished after the merge. Without such a release or deploy within 72 hours the task says "Not checked" and why.
- **Opt-in per project, by an admin.** Off by default; environment (`production`) and time to watch (1, 4 or 24 hours, 4 at first) are set there. A pull request merged before the switch was turned on is not checked. Without a Sentry connection nothing is called.
- **What is compared.** The share of Sentry sessions that did not end healthy: the release after the deploy against the whole environment in a period of the same length just before. Whole hours, because Sentry counts sessions by the hour. A rate, never a raw count.
- **Regression.** The share rose by at least 0.5 percentage points and 1.5 times, and by 3 standard errors; or an error that Sentry first saw in this release has at least 20 events and at least 0.5 events per 100 sessions.
- **Not certain, never healthy.** Another release deployed in either period, no sessions, fewer than 500 sessions before or after, a small rise (2 standard errors), rare new errors, or Sentry not answering. "Healthy" comes only at the end of the time; a regression may be said earlier.
- **Who it waits for.** The person who merged from Hive5, while a member; otherwise the person of the newest linked run; otherwise the admins who may read a linked run. One line in "Needs you", in the group Review (D190), which says numbers and never the text of an error; no other work waits for it.
- **What a person can do.** Create one fix task (linked to the pull request and the release, no assignee, one per release) or say that no fix is needed. Both need a person in the app (D151). Nothing is rolled back, assigned or started (D5, D18).
- **Privacy.** Titles of Sentry errors may hold personal data. Only people who may read a linked run see them (D11, D66); they are not in the decision, the fix task, events, the audit log or server logs.
- **Bounds.** One check per pull request; the row in the database is the lease, so a restart or a second server neither loses nor doubles it. At most 5 checks a minute, one at a time; longer and longer gaps while looking for a deploy; at most 6 looks while watching; 5 retries. A rate limit stops all checks of the organization until the time Sentry gives.

Consequences: migration 570 (`workflow_deploy_settings`, `workflow_deploy_checks`), service `sentry`, `GithubPullRequest.mergeCommit`, decision kind `deploy_regression`, event `workflow.deploy_check.changed`, `HIVE_WORKFLOW_DEPLOY_CHECK_MS`. The `sentry` plugin is unchanged. Its token needs *Project: Read* and *Organization: Read* besides *Issue & Event*; without them the answer is "Not checked".

Known limits: a release may contain other changes (the card gives the number of commits); the period before is not the same time of day; only the first 100 commits of a release and 10 releases per look are read; when only a later release, not the one with the commit, is deployed, the answer is "Not checked".

PRs: `feat/plq-920-after-deploy` (PLQ-920).

<a id="d194"></a>
## D194 (2026-12-28) A live preview has its own origin, and the device's owner opens each one

Context: PLQ-913. People could see a result only as a diff or a screenshot. The application runs on the computer of the person who pays, was written by an agent and has to be treated as hostile. These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision:

- **Its own origin, set up by the operator.** `HIVE_PREVIEW_URL` names a wildcard on another registrable domain than Hive5. Every opened preview gets a random host name there that is never used again, so it shares no cookies, storage or API access with Hive5. Without the setting, or with an address that shares a site with Hive5, previews are off and the page says so; there is no fallback.
- **Off by default, one at a time.** The consent for project commands or browser checks (D182, D189) does not open a preview. The device's owner opens each preview, sees it in the top bar and in Settings, Devices, and closes it at once. It also closes with the run, with the application, when the device goes offline and after 60 minutes.
- **Who may open it.** People who may read the content of the run (D11, D66), signed in to the application; API tokens may not. A one-time ticket travels in the URL fragment and becomes a cookie for that one host. Sessions and access are checked again every 5 seconds, and losing either cuts open connections, WebSockets included.
- **Only the declared port.** The server names a run, the daemon knows its port and connects to `127.0.0.1` on it. No path, header or redirect chooses a host or a port.
- **Runs go first.** Preview bytes use their own sockets with limits on speed, size and number, next to the connection that carries the runs.

Rejected: a path or a port on Hive5's origin (cookies ignore ports, a path shares everything); a sibling subdomain (it can set cookies for Hive5 and counts as same-site); one host for all previews (they would share storage); a frame inside Hive5; the preview over the run connection (it could hold up runs); the ticket in the query (it reaches logs and the Referer header); opening a port of the device; a third-party tunnel.

Known limits: the application runs in the visitor's browser like any unknown website and can show a false sign-in page, so the page warns about passwords. Two previews open at the same time are on one site and can set each other's ordinary cookies. Service workers do not work. A return from a sign-in on another website arrives without the preview's cookie, so the person opens the preview again. The desktop app opens only `https` previews.

Consequences: no migration, previews live in memory and a server restart closes them; runner feature and daemon capability `preview`; `docs/HIVE5-CORE.md` §22; a wildcard DNS name and certificate (`docs/SELF-HOSTING.md`).

PRs: `feat/plq-913-live-preview` (PLQ-913).

<a id="d195"></a>
## D195 (2026-12-28) The server, not the CLI, lets a Hive5 tool with side effects run: one approval, one call

Context: PLQ-897. In "ask first" mode only the agent CLI asked before it called a Hive5 tool. The run token also works for a plain HTTP request to `/mcp/run`, so an agent (or a text that tricked it) could call the tool itself and nobody was asked. These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision:

- **The server checks every call** of a tool that is not marked read-only on `/mcp/run`. It runs when an approval of this run for the same tool and the same input is approved and unused. Otherwise the server decides it like a question of the CLI: stop rules, full access, "Always allow" rules, the autonomy level, "Approve and finish", then a person (D5, D17, D25, D32, D33). The request waits for the answer.
- **One approval, one call.** The question of the CLI reaches the server before the call, so the stored approval is what ties them together; nobody is asked twice. Using it marks the row, so a second or a changed call needs its own decision. An approval nobody used within 10 minutes lets nothing through.
- **Same input** means equal after the tool's own schema read both: defaults filled in, the order of keys ignored. For Hive5 and app tools "Approve and finish" compares the `description` too: there it is content, not a note.
- **Read-only tools ask nothing**, as before. `request_approval` and `request_decision` belong to them: they ask their own question once.
- **Limits.** A caller that closes the connection withdraws its question. With 10 questions of a run waiting, a further call is refused instead of asked.
- **Devices.** Nothing changes in the protocol, so older ones are covered too. When a device does not ask, the server does.

Rejected: a one-time code from the daemon with the call (Codex has no place for it, and older devices would stay open); refusing every call without an approval (Codex with full access and a `permissions.allow` entry in a person's own Claude settings call without asking); a second run token for writing (the session would hold both).

Known limits: tools marked read-only include `remember`, `set_status`, `ask_choices` and the proposals, which write small things without a question, as before. A stolen token of a running run can call those, read what the run may read, do what rules, the level or full access allow without a person, use an approved call before the CLI does (the CLI's own call is then asked about), and put questions to the person.

Consequences: migration 290 (`agent_approvals.used_at`; approvals from before count as used); answers of tools with side effects on `/mcp/run` are SSE with keepalive comments.

PRs: `fix/plq-897-run-mcp-approval` (PLQ-897).

<a id="d196"></a>
## D196 (2026-12-28) Without a sandbox, a Claude agent asks before it reads outside its working directory

Context: PLQ-898. On a device whose owner allowed runs without a sandbox (D156), `Read`, `Grep` and `Glob` opened any file of the device user without a question; D158 blocked only known credential files. These are engineering choices for the owner to review in the pull request, not owner decisions. Supersedes the last two sentences of D158 for these tools.

Decision:

- **Only without a sandbox, and not with full access.** With bubblewrap or Seatbelt nothing changes: the sandbox already decides what is visible. An agent with full access still reads everything, and its stop rules (D33) do too.
- **Inside the working directory nothing asks.** Outside it, "Ask" waits for a person, Auto and permission rules decide as for any other call, and a read-only agent is refused, because it never asks.
- **A run's own folders never ask:** its skills, its attachments (also those of the conversation it continues), the extra folders of the session, and the skills and installed plugins of the CLI. The rest of the session's folder, which holds the run token, is not among them.
- **The question shows where the path really leads.** Links and `..` are resolved first, so Auto does not take a link in the repository for a file of the repository.
- **Unattended runs** treat a file outside like every other tool call that needs an approval: the run waits, or refuses after 15 minutes and goes on where the flow says so.

Consequences: no migration, no change for the server. Runs without a sandbox ask more often than before, for example about `/tmp`, a dependency cache or the main checkout when the run works in its own worktree. It is a question, not isolation: a program the agent starts still reads what the device user can.

Known limits: Codex reads the whole disk by its own policy and does not ask (superseded by D204). An `@path` in the text of a message is read by the Claude CLI itself before the model answers, without a question. A skill that is a link out of the CLI's `skills` folder asks.

The sentence about `@path` is superseded by D205.

PRs: `fix/plq-898-read-outside-workdir` (PLQ-898).

<a id="d197"></a>
## D197 (2026-12-28) The transcript in a task is for people who may read the conversation

Context: PLQ-931. A task made from a conversation stores its transcript. Everyone in the organization who could open the task, its board or its live updates got the transcript, also of a private channel or a DM (against D11). These are engineering choices for the owner to review in the pull request, not owner decisions.

Decision:

- **Access of today.** The transcript follows the right to read the channel at the moment of reading, not at the moment the task was made. Administrators get no exception (D11, D66). Others see that the task came from a conversation, without its content.
- **One way out.** A task never carries the transcript: not in lists, the board, events, automations or other modules. Only `readConversation` returns it, after the check. Existing tasks are covered; no data is rewritten.
- **A run gets what the person who starts it may read.** For someone else the prompt says that the conversation is not included, and the run is not tied to that channel. A revision of a workflow run is checked again for the person who starts it.
- **Nobody started it: public only.** A run started by an event, a schedule or a webhook gets the transcript of a public channel only, even when its author could read more.
- **Workflow run pages show no transcript**, also of old runs, because their participants (D66) may be outside the conversation. The steps still use it.
- **The title and the description stay.** A person wrote or confirmed them for the board.

Known limits: what an agent writes from the transcript (a result, a comment, an artifact) follows the rules of its run and its task, not of the channel. A workflow template that changes the transcript before quoting it (for example shortens it) leaves that part readable to the participants of the run.

Consequences: no migration; `TasksService.readConversation`, `TaskDetailResponse.conversation`; `Task.context.conversation` has no `transcript`.

PRs: `fix/plq-931-task-transcript-access` (PLQ-931).

<a id="d198"></a>
## D198 (2026-12-28) The Arch package says it is a pacman install, and such an install has no in-app update

Context: PLQ-500. The Arch package repackages the `.deb`, so the updater took it for a Debian install and offered an update it could not apply. This is an engineering choice for the owner to review in the pull request, not an owner decision.

Decision:

- **A marker in the package.** The Arch package holds `/usr/lib/hive5/package-manager` with the word `pacman`. The app looks for that file next to its own binary. Every other install (deb, rpm, AppImage, macOS, Windows) has no such file and keeps the in-app update.
- **Said, not only hidden.** On a pacman install, Settings, App and the "newer server" strip say how to update; the check, the channel and the update button are not shown. The native commands refuse too.

Rejected: a build flag (the Arch package holds the binary of the `.deb`, so a flag would need a second build); asking pacman or reading `/etc/os-release` at run time (an AppImage on Arch must keep its updates); rewriting the bundle type inside the binary (depends on how the compiler lays out Tauri's strings).

Consequences: command `app_update_method`, `platform.updateMethod`. A package for another package manager adds its word to the file and a value to `AppUpdateMethod`.

PRs: `fix/plq-500-linux-desktop` (PLQ-500).

<a id="d199"></a>
## D199 (2026-12-28) The open live preview button is to the left of the search

Context: PLQ-939. After testing live previews (D194) the owner asked for the green button of an open preview to be to the left of the search in the top bar. It was between the search and the Inbox bell.

Decision:

- **Desktop:** preview button, search, bell. The search and the bell keep their place when the button appears or disappears.
- **Phone:** the same order, so preview button, search, bell, new message. The owner did not name the phone; this part is an engineering choice to review in the pull request.

Consequences: a new web module slot `shell.topbar.before-search`; `shell.topbar.end` keeps the bell.

PRs: `fix/plq-939-preview-button` (PLQ-939).

<a id="d200"></a>
## D200 (2026-12-28) The agent run page has two full-width tabs, one next step and one message field

Context: PLQ-940. The page of one agent run showed the same diff twice (a 460 px pane and "Result review"), two message fields, five fact chips and four cards before the work, and the start of the model prompt as the title of a run from a task. After acceptance the pane said that nothing had changed, because it compared the working tree with the newest commit.

Decision (the owner's choice, 2026-12-28; it covers the agent run page, not the workflow run page, D179):

- **Header.** The title of the task, the state, who pays and a "..." menu. The agent, the time and the cost are one line below.
- **One bar with the next step**, for example "1 file, +2 -2: review the changes", "The agent asks for approval" or the live preview. Nothing to do: no bar.
- **Two tabs, "Work" and "Changes".** "Changes" uses the full width: the files on the left, the diff on the right, unified or side by side, with accept, revise, commit and PR at the top. It replaces "Result review" and the side pane. While the agent works it shows the live changes and the number of files.
- **One message field**, always at the bottom, in both tabs. Comments on lines stay.
- **"Details", folded:** device, sandbox, network, autonomy, usage, a stopped environment, the raw log and the full prompt.
- **Never folded:** who pays, requests that wait for a person, gate decisions, errors and blocked states (D9, D174), a failed environment, a missing consent, a ready preview and the way to close an open one (D194).

Engineering choices, for the owner to review in the pull request:

- **No changes, no tabs.** A run without a repository has only "Work", so there is no tab row.
- **Which changes.** A working run shows the live working tree. An ended run with a result shows the versions of that result, so accepted and saved changes stay visible.
- **Side by side** gives both versions half of the width and wraps long lines, so the new version is never outside the window. The unified view keeps lines whole and scrolls sideways.
- **What the field does.** It says so under itself: a correction while the agent works, "Revise" while the result is open, otherwise the next instruction. When nobody can write, it is off and gives the reason. After "Revise" the page opens the new run.
- **The first message is the person's text.** For a run from a task: the description and the added instruction, without the rules for the model. The prompt sent to the model does not change; "Details" holds it in full.
- **The title comes from the run, not from the task.** New runs store it. For older ones it is read from the prompt that the reader may already read, so a title never shows a task to someone who may not see it, and a private run (D11) shows no title. Nothing is rewritten in the database.
- **The closed "Details" line names the exceptions**: the device, no sandbox, no repository, reduced rights, a network or an autonomy other than the default.
- **Tools the agent was refused, its own decisions and code review findings stay in "Work"**, because a person can act on them.

Known limits: a revision or a same-session continuation started before this change has no task title in its prompt, so it keeps its old title.

Consequences: no migration, no new route. `givenRunTitle`, `runDisplayTitle` and `runMessage` in contracts; the slot `agents.run.environment` gets `place` (`bar` or `details`) instead of `className`. Old links (`?view=activity|raw|review|changes`, `#przeglad`, `#zmiany`, `#uwagi`, `#continue`) open the matching place.

PRs: `feat/plq-940-run-page-calm` (PLQ-940).

- Superseded in part by D206 (the tabs are above the next step).

<a id="d201"></a>
## D201 (2026-12-28) A server stop before the device got the job: the run waits and starts by itself, once

Context: PLQ-937. A server that stopped between "running" and the end of the hand-over cancelled the run. D31 says that a run interrupted by a restart waits for "Continue". This is an engineering choice for the owner to review in the pull request, not an owner decision.

Decision:

- **Not sent: it waits for its device.** The run goes back to "waiting for a device" with a new deadline (30 minutes; 24 hours for automations) and starts once when the device is connected again. Nothing ran and nobody's limit was used, so there is nothing to ask a person about; D31 stays for work that had started.
- **Sent: it stays on the device**, which reports it after the restart. When the device does not know the run, it fails after 2 minutes and is not started again, because the server cannot tell a lost message from work that was lost halfway.
- **A run that already waited for an offline device survives the stop** too, as its deadline promises. Before, a clean stop cancelled it.
- **A person's cancel wins.** A cancelled run is stored as cancelled before the server stops, also when the device could not confirm; the device stops it when it reconnects.

Not changed: on a clean stop the workflow engine ends the agent run of its own steps, and each such step starts again with a new run after the restart.

Known limit: a killed server (no clean stop) cannot put the run back. It stays "running" and fails 2 minutes after the next start.

Consequences: no migration. A closing server refuses new device connections.

PRs: `fix/plq-937-restart-fresh-run` (PLQ-937).

<a id="d204"></a>
## D204 (2026-12-28) Without a sandbox, a Codex agent sees only its run, and asks to go outside

Context: PLQ-934. Codex runs its commands in its own sandbox, but the modes Hive5 used (`read-only`, `workspace-write`) let it read the whole disk of the device user. A read-only Codex agent did so without a question; one that asks could open any image without one, and in older Codex versions any file. These are engineering choices for the owner to review in the pull request, not owner decisions. Supersedes the known limit about Codex in D196.

Decision:

- **Same scope as D196:** only without bubblewrap, and not with full access.
- **Codex enforces it.** Hive5 gives Codex a permission profile with the folders of the run: the working directory, skills, attachments, the CLI's own skills, system folders, and for a worktree the `.git` of its repository. For a command, everything else does not exist, also behind a link. Unlike for Claude, this covers programs the agent starts too.
- **Ask waits for a person, read-only is refused.** An agent that asks can request one command outside Codex's sandbox. It is a normal command question, so Auto and rules decide it as before.
- **The device's extra paths count.** A Codex run without a sandbox may read the paths listed in Settings, Devices, Sandbox, also when the sandbox is switched off. It cannot write there.
- **No silent fallback.** When Codex does not confirm the profile (older than 0.130.0), the run stops and says to update Codex.

Consequences: no migration. Tools installed in the home directory (nvm, mise, pyenv, `~/.cargo`), caches there and `/tmp` are not visible to such a run, as in the Hive5 sandbox. The agent asks to run the command outside, or the owner adds the folder to the extra paths. Temporary files go to a private folder. Where Codex cannot start its own sandbox, its commands failed before too; now the run also goes on without the project's `AGENTS.md`, and says so.

Known limits:

- **Windows is unchanged.** Codex's default Windows sandbox cannot limit reads and would refuse every command. Hive5 recommends WSL2 there.
- An approved command outside the sandbox gets all rights of the device user, not only that read. Codex 0.130.0 and 0.138.0 refuse such a command instead of asking; 0.150.0 and newer ask.
- System folders such as `/etc` and `/usr` stay readable without a question.

Rejected: checking the text of commands for paths (a script or a variable hides them); switching Codex's sandbox off and asking for every command (more questions and no protection for writes).

PRs: `fix/plq-934-codex-read-outside` (PLQ-934).

<a id="d205"></a>
## D205 (2026-12-28) The Claude CLI does not open files named with `@` in a message by itself

Context: PLQ-933. The Claude CLI put the content of every file or folder named as `@path` in a message into the request before the model answered. No tool was called, so nobody was asked. Task descriptions, comments, chat messages and webhook payloads reach the prompt with their `@` unchanged, so a stranger's text could choose a file. These are engineering choices for the owner to review in the pull request, not owner decisions. Supersedes the sentence about `@path` in the known limits of D196.

Decision:

- **The CLI's own switch, not a rewrite of the text.** Every Claude agent session and every judge job runs with `CLAUDE_CODE_DISABLE_FILE_MENTIONS=1`. E-mail addresses, mentions, package names and code stay as written.
- **For every message, not only for text from outside.** One prompt mixes the words of a person with quoted text of others, and the CLI cannot tell them apart.
- **In every permission mode, with and without a sandbox.** The bubblewrap sandbox hides known secrets, but still shows other files outside the working directory.
- **A person's own `@path` keeps working in another way.** The model gets the path and a note, and opens the file with `Read`: without a question inside the working directory, by the rules of D196 outside it.

Consequences: no migration; sessions saved before the update get the setting too. Opening a file a person named takes one tool call more, and the model decides whether to make it. Attachments do not change.

Known limits: the switch exists since Claude Code 2.1.299 (October 2026). Older versions ignore it and still read the file; the daemon does not check the version. The device user can turn the expansion back on in `env` of their own `~/.claude/settings.json`; a repository cannot. The note of the CLI also names paths that came from quoted text.

PRs: `fix/plq-933-at-path-reads` (PLQ-933).

<a id="d206"></a>
## D206 (2026-12-29) The run page: tabs right under the header, and code on a phone's first screen

Context: PLQ-941, a follow-up to D200. The owner accepted three points after looking at the page: an empty note about a code review, tabs that moved when "Changes" opened, and a phone screen without any code. How they are solved is an engineering choice for the owner to review in the pull request, not an owner decision.

Decision:

- **The tabs are above the next step.** Header, tabs, next step, content. The bar can be there, change or be gone without moving the tabs. This changes only the order in D200: the bar still shows in both tabs, except the row that leads to the changes when they are already open.
- **A code review is named only when there is one**: done, in progress or not finished.
- **On a phone, one main button.** "Accept this version", and after acceptance "Create a commit and PR". The other actions are in a "..." menu. "Create a commit and PR" is there from the start, switched off and with the reason. A person who may only revise sees "Revise" without a menu.
- **On a phone, the file list is one line** with the number of files, the lines added and removed and what they are compared with. It opens to the files and the model that wrote the code. The note that not all files fit stays outside the fold.

Not changed: what D200 never folds (who pays, waiting requests, errors, blocked states, the preview), the wide layout of "Changes" and other places that show a diff.

Known limit: a tall notice, such as a limit pause or a wait for a device, can still take the phone's first screen, because it is never folded.

Consequences: no migration, no new route.

PRs: `feat/plq-941-changes-tab-polish` (PLQ-941).

<a id="d207"></a>
## D207 (2026-12-29) A task card has a thin bar with the stages of its work along the bottom edge

Context: PLQ-942. The stages of a task (D192) were visible only after opening it; its card on the board had a chip with the current stage alone.

Decision of the owner (2026-12-29):

- A thin bar along the full bottom edge of the card, following its corners, without a caption or numbers.
- One segment per stage the workflow of the task really has. Stages, not percentages: nothing is estimated.
- A done stage is filled, and the current one looks different from done and from not started. One neutral colour: state colours stay in the stage chip, which stays as it is.
- No bar for a task without stages, and none in a done column.

Engineering choices for the owner to review in the pull request, not owner decisions:

- **The bar repeats the strip in the open task.** Both come from the same function, so a segment is filled exactly when the strip says "done".
- **Current means begun and not done:** in progress, waiting, on hold, failed, stopped, a pull request that is open or closed without a merge. Such a segment is a lighter shade of the same colour, and the chip says which state it is. Two stages that run side by side are both current.
- **A skipped stage keeps its segment, empty,** and is not counted as done. A finished task with a skipped stage has no full bar. Hovering says "skipped".
- **Going back after a rejected review** empties the stages that are to be done again, because the newest attempt of a step decides (D192). The bar may get shorter.
- **A run that has not begun a step** shows an empty bar, as the strip does, although there is no chip yet.
- **Words.** Hovering the bottom edge names every stage and its state. A screen reader gets "2 of 4 stages done" as the description of the card.

Consequences: no migration, no new route and no new query. `GET /api/workflows/projects/:projectId/task-stages` also returns `allStages`, only stages and their states, to the same people as before (D9, D11, D66). The field is optional: an older client ignores it, and with an older server the card has the chip alone. New web slot `task.card.edge`: the tasks module decides where it is shown, because only it knows the done columns.

PRs: `feat/plq-942-task-card-progress` (PLQ-942).

<a id="d208"></a>
## D208 (2026-12-29) Calmer Home, Inbox and Marketplace: one line while all is fine, three items per category

Context: PLQ-946. The owner asked whether the screens show too much and whether part of it could be unfolded on demand, and chose fewer panels plus folding. Home was 1.8 screens on a desktop and 2.6 on a phone, Marketplace "All" 2.7 and 6.3, and a missing device was told in five places on Home. The owner has not decided whether "Recent activity" should go, so it stays.

Decision of the owner (2026-12-29): fewer panels, and folding for what is not needed at once.

Engineering choices for the owner to review in the pull request, not owner decisions:

- **"Counters and status" is one line while all is fine.** The closed line names every number that is not zero (runs in progress, my open tasks, tasks to review, decisions taken for me, agents working, no device online out of those added). It is open by itself when something is wrong, stuck or waiting that "Needs you" does not list, or when that widget is hidden. When the only thing waiting is listed in a visible "Needs you", it stays closed and says "Apart from what needs you, everything is fine", never plainly that everything is fine. Blocked runs are counted for the whole organization, so more of them than "Needs you" lists opens it. Somebody may fold it: the problems stay on the line as chips. Tasks in review are counted for the whole organization, so they are named on the line but do not open it.
- **"Recent activity" starts folded** and says how many events there are and how many failed. Opening it is remembered on that device.
- **"My Claude limits" without data** is one line with its action. With data nothing changes.
- **"Since you left" leaves out what "Needs you" lists** while that widget is visible. Messages and errors stay. With "Needs you" hidden, everything is listed as before.
- **"First steps" is on Home only,** not in the Inbox (refines D177).
- **Marketplace "All" shows three items per category** with the link to the rest, and compact rows on a phone. Categories and search show everything, as cards.

The saved order and visibility of the widgets stay as they are.

Consequences: `docs/DESIGN.md` (Dashboard widgets, card grids). Web only: no API, database or permission change.

PRs: `feat/plq-946-calmer-home-marketplace` (PLQ-946).

<a id="d209"></a>
## D209 (2026-12-29) Advanced parts are folded, and a screen does not say the same thing twice

Context: PLQ-947. A review of all screens found too much on them at once: a long agent form, a wait repeated up to four times on a task, a run's time and an automation's state and schedule said several times, and a wall of `{{...}}` variables under the fields of a workflow step.

Decision of the owner (2026-12-29): fewer panels, details in folds.

- **Agent form.** Identity, personality, instructions, model and permissions, skills and apps are in view. Network access, knowledge scope, code review and safety guards are under "Advanced", in the editor and when creating an agent.
- **Task.** A wait for a person is said once, at the top. Evidence without a criterion and a cost of $0.00 are not shown.
- **Workflow run.** The time is said once. The step log, raw output and raw input are in one "Technical details" fold.
- **Automation.** The state and the schedule are in the header; the definition panel keeps the schedule as part of the definition.
- **Workflow step.** Variables are behind an "Insert variable" button next to the field.

Engineering choices for the owner to review in the pull request, not owner decisions:

- **The closed row of "Advanced" names every value that is not the default**, as the options of a run do (D174), also a network the organization does not permit.
- **The fold opens by itself** from the section menu, from a link to one of its parts and when the server refuses a value in it. The error is shown at that part, and the closed row says "Not saved".
- **"Where it runs" stays in view** with the model, because it says who pays (D9).
- **On a task, only a repeated wait is left out.** The mark in the stage strip stays. The badge under Context stays for a run that the top does not name, and "On hold", failed and stopped always stay.
- **Evidence and cost stay when they say something:** a proof of a removed criterion, a partial cost, or runs the viewer may not see (D9, D11).
- **An error of a step is never in the fold**, and the fold is open while a running step writes its log. An earlier attempt keeps its own time.
- **A person who has no switch on an automation** sees its state as a chip.
- **A variable goes in at the caret,** or at the end of a field nobody has visited. The menu lists all steps, not the first eight.

Known limits: a run that really cost $0.00 looks like one without a cost. A domain typed but not added is lost when "Advanced" is closed.

Consequences: no migration, no new route, no change to permissions. `Field` has an optional `action`, `Disclosure` can be controlled, content of a `Collapse` is never wider than its place, `@/ui` has `InsertVariable`, and the slot `task.top` can tell the task which waiting runs it shows (`onWaitingShown`).

PRs: `feat/plq-947-fold-advanced` (PLQ-947).

<a id="d210"></a>
## D210 (2026-12-29) A wizard for a new project, and the project settings in tabs

Context: PLQ-950, part of PLQ-944. "New project" asked only for a name and a description. The repository, Linear, Sentry and autonomy had to be found later in one long dialog.

Decision of the owner (2026-12-29): a wizard for a new project: name and description, repository, integrations, autonomy, done. Only the name is needed. The project settings show the same parts as tabs instead of one long scroll.

Engineering choices for the owner to review in the pull request, not owner decisions:

- **The project is created right after the name.** Each later step saves its own part. A failed step says that the project exists and keeps what was typed; a retry repeats only that step. Going back changes the project and does not create another. Closing early keeps the project and says where to finish.
- **A member sees the name, autonomy and the end** (D76). Autonomy is there because every member may set their own level for a project. After the project exists, only an admin may change its name.
- **Autonomy is the existing picker.** Without a change the project follows the usual level.
- **Linear and Sentry stay text fields.** No API lists their projects, so the field says where to find the value. An integration that is not connected says so, with a link to Settings.
- **Tabs: General, Repositories, Integrations, Agents.** Readiness and environments are with the repositories, the check after a deployment with the integrations, because it reads Sentry. Everything else from the modules is under Agents. Archive is in the footer of every tab.
- **Nothing is lost silently.** A tab with unsaved changes is marked, Save covers all tabs and opens the one with an error, and closing or leaving asks first.
- **One frame for wizards** (`Wizard`, `WizardDialog` in `@/ui`), for the next ones too.

Consequences: no migration, no new route, no change of permissions. New web slots `project.settings.repositories`, `project.settings.integrations` and `project.autonomy`; `project.settings` is now the Agents tab.

PRs: `feat/plq-950-project-wizard` (PLQ-950).

<a id="d211"></a>
## D211 (2026-12-29) A new automation is made in three steps: When, What, Check

Context: PLQ-952. The form for a new automation showed everything at once: name, description, project, on behalf of, where to run, trigger, schedule, actions and a wall of `{{...}}` variables.

Decision of the owner (2026-12-29): a wizard for a new automation (one of four wizards chosen together with fewer, folding settings panels).

Engineering choices for the owner to review in the pull request, not owner decisions:

- **Three steps.** When (trigger and conditions), What (actions), Check (a summary in plain words, name, project, who it runs as and pays, on or off). "Next" stays on and marks what is missing in the step; an error found later is shown in Check next to a button to its step. Going back keeps everything.
- **The name is suggested** from the trigger and the first action, or from the template while its trigger is unchanged. It follows changes until a person edits it.
- **"Advanced"** holds the time zone, server downtime, where to run, the deduplication key and the description. The closed row names every value that is not the default (D174). The time field says which time zone it uses, and who pays (D9) is always visible.
- **A new owner resets "Where to run"**, because a device of the previous owner cannot run the automation.
- **Templates and the marketplace.** A template opens the wizard filled in. Edit on a marketplace automation that needs setup, is off and has never run opens it too. A missing agent or workflow is asked for in What, also when the marketplace names one that is not installed.
- **Editing** an existing automation keeps the full form on one page, with the same parts.
- **Variables** are behind "Insert variable" at each field and go in at the cursor. Results of earlier actions are offered only where there are earlier actions.

Known limit: the server clears "Needs setup" only when the marketplace settings are saved, so the mark can stay after the automation is set up in the wizard. The old form had the same limit.

The known limit is fixed by PLQ-953: saving the automation clears what it fills in.

Consequences: web only, no migration, no API or permission change. Uses the `Wizard` frame in `@/ui` from PLQ-950.

PRs: `feat/plq-952-automation-wizard` (PLQ-952).

<a id="d212"></a>
## D212 (2026-12-29) Settings have 17 panels made of sections, long lists fold, and the overview shows what applies now

Context: PLQ-948. Settings had 24 panels. Topics that belong together were apart (autonomy, approval rules and stop rules), some panels were long lists of rarely changed things, and the overview repeated hints instead of saying what is set. Supersedes D105 in part: its six groups, its list of panels and "Overview and profile". Whom a setting changes, and finding everything in the command palette, stay.

Decision of the owner (2026-12-29): fewer panels, and folding.

- **24 panels become 17**: Profile, Appearance, Notifications, AI accounts, API tokens; Agent work (when a run ends, pull request fixes, agent worktrees), Autonomy and approvals (autonomy and brake, approval rules, stop rules), Agent network, Gate rules; Members, Team limits, Projects; Devices, Integrations (GitHub and Sentry, A2A agents, Tailscale), Knowledge search; App, Features (features in preview, modules).
- **Long lists fold**: integrations, sounds, channels, built-in stop rules.
- **The overview shows current values** and is what Settings opens with.

Engineering choices for the owner to review in the pull request, not owner decisions:

- **Five groups.** "Agent work" and "Safety" are one group, "Agents", because a panel now has the name "Agent work".
- **Sections.** The shell owns the list of panels; a module contributes sections to them (`settingsSections`). The role stays with the section, exactly as before: a member still sees approval rules and stop rules, although autonomy is for admins. A module that is off takes only its sections, and a panel without sections is not shown.
- **Whom it changes** is said per section where a panel mixes, else once.
- **Folds.** A panel opens with the section the link names, else the first one. A closed section shows its current value, worktrees that wait for a decision included.
- **Old links.** The old `?tab=` ids are the ids of the sections, so every old link opens the right panel at the right section. The command palette keeps one entry per section.
- **Values.** A value that is still loading, or could not be read, is blank. AI accounts and App show their hint, and pull request fixes have no value with more than ten projects.
- **Moved.** How agents should reply to you and the password are in Profile. "Run the setup again" is at the bottom of the overview.
- **Integrations** are a list; the form has its own address (`?tab=automations-integrations&integration=github`). The state says "Set up and on" instead of "Connected", because saving does not test the token.
- **Features.** Each one appears once, with "For the organization" (admins) and "For me". The organization switch of the channel document is the switch of its module. Workspace tools keep the module switch above the switches of the single tools.
- **Phone.** The overview is the list to pick from and a panel has a link back to it. The two rows of tabs are gone.

Consequences: no migration, no new route, no change of permissions or of what an agent may do. The flag that turned off the channel document for an organization, apart from its module, has no switch of its own any more: where it is off, the organization switch shows off, and turning it on clears the flag. The Guide's product skill has version 0.1.1 with the new paths. Closing a section drops text typed in it and not saved.

PRs: `feat/plq-948-fewer-settings-panels` (PLQ-948).

<a id="d213"></a>
## D213 (2026-12-29) GitHub and Sentry are connected in five steps: Token, Test, Projects, Events, Done

Context: PLQ-949. The form of an integration showed the token, the webhook secret, the API address, the webhook and polling at once, and sent people to the documentation for the permissions.

Decision of the owner (2026-12-29): a wizard that connects GitHub or Sentry step by step (one of four wizards chosen together with fewer, folding settings panels).

Engineering choices for the owner to review in the pull request, not owner decisions:

- **Where it starts.** A GitHub or Sentry row that says "Not set up" opens the wizard. An app that is not installed has a "Connect" button; saving installs it, as the form always did. The form stays for editing and has the button "Set up step by step".
- **Permissions come from the calls the server makes.** GitHub: Pull requests and Contents read and write (agents push branches and workflows merge), Actions and Commit statuses read, Metadata read. Sentry: Issue & Event read and write, Organization read (the connection test and release health), Project read (releases and deploys). The GitHub link fills them in.
- **The test runs before anything is saved**, with the values just typed. A failed test says why and leads back. Going on without a passed test is possible, and the last step then says "Saved, test failed". "Tested" is shown only for a test that passed in this wizard; the result is not stored.
- **Saving per step.** The token is saved, and the integration turned on, when leaving the test. An empty token or secret keeps the saved one.
- **Repositories and projects are typed.** No API lists them. A GitHub repository is added to the project and the test runs again, because it checks the access to it. The Sentry test does not check project names, and the step says so.
- **Webhook or polling.** One choice with a sentence on when to pick which. Polling is proposed when the address of Hive5 looks private. The wizard makes a GitHub webhook secret and shows it only until it is saved.
- **"Event received"** counts real events. The server does not record GitHub's ping, so the step says that the ping does not count.
- **"Advanced"** holds the API address; the closed row names it when it is not the default (D174).
- **Closing early** asks when something typed would be lost, and says what is saved and what is not set up.

Consequences: web only, no migration, no new route, no change of permissions. Uses the `Wizard` frame in `@/ui` (D210).

PRs: `feat/plq-949-integration-wizard` (PLQ-949).

<a id="d214"></a>
## D214 (2026-12-29) A wizard sets agent safety for the organization: Careful, Balanced or Custom

Context: PLQ-951. The autonomy level, the agent chain brake, the agent network and the gate rules are in separate panels, and an admin had to know all of them.

Decision of the owner (2026-12-29): a wizard for agent safety with presets (one of four wizards chosen together with fewer, folding settings panels). It changes nothing by itself, never offers Full for the whole organization, and never loosens anything silently.

Engineering proposal for the owner to review in the pull request, not an owner decision. The values are in one constant, `SAFETY_PRESETS`:

| | Careful | Balanced | Hive5 default |
|---|---|---|---|
| Autonomy for everyone | Ask | **Auto** | Ask |
| Chain brake | 3 runs or 10 % | 6 runs or 15 % | 6 runs or 15 % (D19) |
| Network restriction | allowlist, binding | allowlist, left as a default if nobody saved it | allowlist, only a default |
| Extra domains / full access of a single agent | not permitted | not permitted | not permitted |
| Approval by someone other than the author | required | left as it is | not required |

- **Auto is the one difference between Balanced and the defaults.** Without it Balanced would change nothing in a new organization. The review marks it "Looser than now", and "Keep as it is" leaves Ask.
- **A preset only raises** the network restriction and the gate rules. Other gate rules (roles, people, checks, artifacts, number of approvals), the organization's own domains and the switch of the default list stay. The level, the brake and the two network permissions are set to the preset's values, and a looser one is marked.
- **Custom** starts from today's values, one step per part. A preset has one step with all parts.
- **The review** lists every value as now and after, or "Unchanged", what is binding, and the exceptions that keep their own values: the viewer's own level, levels of projects, agents and channels (up to 50 of each are checked), brake exceptions, network overrides, agents with their own network access, gate rules of projects.
- **Saving** goes part by part and stops at the first error. The review then says what was saved, and a retry repeats only the rest.
- **Changes of others.** Every part is read again just before it is written. A value somebody else changed stops the save, and the review shows it; a value the admin did not touch follows the other person's change.
- **Full for the organization** cannot be stored today (a database constraint). If it is ever read, the wizard says so and replaces it with Auto, which is how Hive5 already treats it.

Known limits: the API has no version to compare, so a change made in the moment between the last read and the write can still be overwritten. Personal levels of other people and levels of automations are not listed, because no single request returns them.

Consequences: web only, no migration, no new route, no change of permissions or defaults.

PRs: `feat/plq-951-safety-presets` (PLQ-951).

<a id="d215"></a>
## D215 (2026-12-29) A marketplace update keeps what a person edited on the automation

Context: PLQ-958. Every update of a marketplace automation, and every save of its marketplace settings, wrote the catalog file over the automation. Edits were lost, and an automation set up in the wizard was turned off again. The owner asked to fix that; the rules below are engineering choices.

Decision:

- **An edited field stays, an untouched one follows** the new version and the settings. Compared are the name, description, project, the trigger as a whole, and each field of each action. The agent, the workflow and the place of the reply count as one field each.
- **Actions.** An action the new version adds comes in. One a person added stays, and one a person removed does not come back. One the version drops goes only when nobody edited it.
- **A setting just chosen in the marketplace wins** over the edited value of its field (for example another channel), because it is the newer choice. It never replaces an edited text.
- **On or off.** The automation is turned off only when a required setting is missing in the result, when the item is turned off in the marketplace, or by D153 / D154.

Known limits: an edited field gets no notice that the new version changed it too. Actions without ids are merged only while their kinds and order are the same as in the catalog.

Consequences: migration 640 (`automations.catalog_base`), empty for existing rows and filled at server start. No new route.

PRs: `fix/plq-958-keep-automation-edits` (PLQ-958).

<a id="d216"></a>
## D216 (2026-12-29) The "…" menu of a screen is in the top bar, left of the search

Context: PLQ-960. The "…" menus were at a different place on every screen, and the agent page and the workflow editor had many buttons beside them.

Decision of the owner (2026-12-29), on a computer:

- **Home, Agents, an agent, a workflow run:** the "…" menu is in the top bar, left of "Search or jump to…".
- **An agent:** On / Off and Edit are in the menu too, next to Publish.
- **A channel:** the channel document opens from the menu, no longer from its own button.
- **The workflow editor:** Versions and Publish are in the menu. Runs, Run and Save stay as buttons.

Engineering choices: a phone has no such bar, so there the same menu stays in the page. "On" is a row that says what it will do ("Turn off" or "Turn on"). An agent that is off still says so on its page, with a button to turn it on. Versions open as a list with "Restore". When publishing is not possible, the row says why.

Consequences: web only. A screen uses `PageMenu` from `@/shell` for its menu.

PRs: `feat/plq-960-top-bar-menus` (PLQ-960).

<a id="d217"></a>
## D217 (2026-12-29) A new automation opens in a dialog

Context: PLQ-961. A new agent, workflow and task open in a dialog, only a new automation opened its own page.

Decision of the owner (2026-12-29): a new automation opens in a dialog too. The three steps of D211 stay.

Engineering choices: every place that starts one opens the same dialog, and `/automations/new` goes to the list with the dialog open. Closing asks first when something was filled in. Editing, and setting up an automation from the marketplace, stay on a page.

Consequences: web only.

PRs: `feat/plq-961-automation-dialog` (PLQ-961).

<a id="d218"></a>
## D218 (2026-12-29) Work streams, agent runs and automations have their "…" menu in the top bar too

Context: PLQ-962. D216 moved the "…" menu on the screens the owner listed. A work stream and an agent run still had it in the page, and an automation had five controls in a row.

Decision of the owner (2026-12-29): these three screens follow D216 as well.

Engineering choices: on an automation's page On / Off, Edit, Publish and Delete are in the menu and "Run now" stays a button beside the name. Whether the automation is on is a chip in the status line for everybody. Pause, Resume and Stop stay buttons on a work stream and an agent run.

Consequences: web only. `PublishButton` is gone; a screen offers publishing with `usePublishMenu` from `@/shell`.

PRs: `feat/plq-962-top-bar-menus-rest` (PLQ-962).

<a id="d219"></a>
## D219 (2026-12-29) Tasks come before Agents in the main menu

Context: PLQ-963. Decision of the owner (2026-12-29): in the main menu Tasks is above Agents. The rest of the order stays: Home, Chat, Tasks, Agents, Workflows, Automations, Knowledge, Files.

Consequences: web only (`order` of the two navigation items). The bottom bar on a phone and "More" follow the same order.

PRs: `feat/plq-963-tasks-above-agents` (PLQ-963).

<a id="d220"></a>
## D220 (2026-12-29) A link, value or action is on a screen once

Context: PLQ-964. An open task showed the link to its Linear issue twice, and the owner asked to look for such repeats in the whole app. All screens and settings were checked for the same text, link and button shown twice.

Decision of the owner (2026-12-29): remove what repeats and is not needed.

- **Task.** The source is one link in the header ("Linear PLQ-531"). Context does not list the source again, nor the message the conversation starts from, nor the workflow run whose stages are at the top. The two "…" menus are one, in the header. Who created the task is said in the history, and under it only when the history shown does not reach that far.
- **Knowledge document.** Type, scope, tags, author and marketplace version are above the title only, not in the side panel too.
- **Automation.** The last run and the project left the status line: the run history and the definition say them.
- **Home.** "Since you left" leaves out the messages that "Unanswered messages" lists.
- **Chat.** The card under a decided gate has no second "Open the run".
- **Team and limits.** Unknown limits are said in the two windows only.
- **Settings.** The first box of AI accounts, API tokens, Projects and App does not repeat the page title.

Engineering choices: a run under Context stays when it is on hold, failed or stopped, or waits and the top does not say so (D209). What repeats on purpose stays: values that can be changed next to where they are shown, the same state on different rows of a list, and the schedule of an automation (D209).

Consequences: web only. The `task.top` slot reports the run it shows (`onRunShown`), and `ListSection` works without a title.

PRs: `fix/plq-964-shown-twice` (PLQ-964).

<a id="d221"></a>
## D221 (2026-12-29) The splash is a calm mark, and a swarm of bees on the first start and after an update

Context: PLQ-968. The splash of the desktop app was a meadow with flowers and two plush bees. It did not fit the calm look of the app (D113), and after it came a second, empty screen with "Connecting to Hive5…".

Decision of the owner (2026-12-29), supersedes D114 point 2 for the splash:

- **Every day:** the background of the app, the flat honey pentagon and the name Hive5. No bees, no sound.
- **On the first start and on the first start after an update:** the screen is packed with plush bees that fly apart and uncover the mark.

Engineering choices: the version of the desktop app last started is kept on the device (`hive.splash.version`). The splash stays while the app connects and says so under the mark after 0.7 s; after 9 s it leaves in any case. The buzzing belongs to the swarm and keeps its switch in Settings. With reduced motion there is only the still mark. `?splash=1` and `?splash=swarm` show the two in a browser.

PRs: `feat/plq-968-splash` (PLQ-968).

<a id="d222"></a>
## D222 (2026-12-29) The mark puts itself together in the swarm splash too

Context: PLQ-969. In the splash with the swarm (D221) the mark already stood there when the bees flew apart.

Decision of the owner (2026-12-29): the mark puts itself together there as on every other start. It begins once the bees have left the middle, and the splash does not get longer.

PRs: `fix/plq-969-swarm-mark` (PLQ-969).

<a id="d223"></a>
## D223 (2026-12-29) The rail shows names, and the status bar is calmer

Superseded by D236 (one menu; the status bar shows only while the menu is collapsed).

Context: PLQ-972, the first part of the calmer look (PLQ-970). The owner asked for a friendlier, more intuitive and modern interface and accepted a mockup of the screens. The rail had icons without names, and the status bar was small technical text.

Decision of the owner (2026-12-29), changes D113 for these two parts:

- **Rail.** Every section has its name under the icon, and the count of what is unread is a number, not a dot.
- **Status bar.** It stays on by default with the limits, the load of the computer and the machines, what waits for the person, and the connection. The text is larger and the values have small meters.

Engineering choices: the response time, the versions, the agents at work and the automatic decisions moved to the tooltips; agents at work stay on the bar when no decision waits. Warnings keep their colour on the bar. The limit meters under Home show only when the bar does not show the limits, and in the phone drawer.

PRs: `feat/plq-972-menu-status-bar` (PLQ-972).

<a id="d224"></a>
## D224 (2026-12-29) Larger text, more room and a smooth primary button

Superseded in part by D232 (the primary button).

Context: PLQ-973, the shared style of the calmer look (PLQ-970, D223). The text was small and dense, and the felt button stood out from the calm surfaces.

Decision of the owner (2026-12-29), after the accepted mockup; supersedes D119 and changes the sizes of D68 and D113:

- **Text** is one step larger: the interface 14 px, chat and documents 15 px, small text 12 and 13 px.
- **Controls** are 28, 32 and 36 px with a mouse; on touch screens they stay at 44 px.
- **Corners** are 1 to 2 px rounder. The section panel is 264 px and the top bar 48 px.
- **Primary button:** a flat honey fill, without texture, stitch or shadow. The landing page keeps its felt button.

Engineering choices: the change is in the tokens of `apps/web/src/styles.css`, so it reaches every screen at once; text sizes written in pixels in modules now use the tokens. The mockup drew the default button at 36 px. The app uses 32 px, because the same size also serves dense rows and toolbars, and 36 px is the large size.

PRs: `feat/plq-973-shared-style` (PLQ-973).

<a id="d225"></a>
## D225 (2026-12-29) Home has one list of what waits, and All tasks works without a project

Context: PLQ-974, part of the calmer look (PLQ-970, D223, D224). Home showed the same matters in several places (decisions, messages, live agents, limits, events), and Tasks opened with a request to pick a project.

Decision of the owner (2026-12-29), after the accepted mockup; changes D130 and D208 for these parts:

- **Home** is one column: what waits for me in one list, then who works now, then one line about what happened. Details unfold.
- **All tasks** shows the tasks of every project at once.
- **A task** has its state and the next step at the top; details and history are folded.

Engineering choices: unanswered messages are at the end of the list, but the amber count stays the number of decisions, the same as on the status bar (D177). The Live block left the Home panel, because the page shows it. The limits are on Home only when the status bar does not show them, and on a phone, which has no bar. In All tasks a card opens the task and is moved on the board of its project. A linked task opened with no project picked no longer switches the project. English says "Waiting for you" instead of "Needs you", as the status bar does. Saved widget orders and hidden widgets stay as they are.

PRs: `feat/plq-974-home-tasks` (PLQ-974).

<a id="d226"></a>
## D226 (2026-12-29) Agents are calm cards, a run has a human title, and system messages line up

Context: PLQ-975, the agents and chat part of the calmer look (PLQ-970, D223, D224). Lists and the run page showed the raw prompt as the name of the work, the panel of Agents was sorted by device, and system messages in chat stood in the middle with their bullet marks apart from the text.

Decision of the owner (2026-12-29), after the accepted mockup; changes D80 in how the panel is grouped:

- **Agents** are cards with the bee, the name, the role and one state in words.
- **The name of a run** says what it is about (the task, the workflow step or the conversation). The full prompt stays on the run page.
- **The panel of Agents** groups my sessions: waiting for a person, working, finished today.
- **System messages in chat** are small and in the message column, on the left.

Engineering choices for the owner to review in the pull request, not owner decisions:

- **Work stays first** (D183): agents with visible work are rows above the cards, not cards with a state. A card always says "Ready", its own status line, or "Off". "Ready" does not change with work the viewer cannot see (D11).
- **One place for the title**: `runDisplayTitle` in `@hive/contracts`. A workflow step stores "step: task" when it starts. An older run gets the same title from its prompt, else the first sentence without Markdown. The usage page and Inbox use it too.
- **"Stuck" is a group of the panel too**, as on the page, because a run stopped at a limit does not wait for a person.
- **Finished today** are runs I started and pay for, from the latest 30. Five are shown, the rest on demand.
- **Devices stay** below the sessions, with the sessions of other tools and "Add machine". A row names the device only when it is not this computer.
- **The time** of a system message is in the avatar column.

Consequences: no migration, no new route, no change of permissions. New workflow runs carry the existing `runTitle` in their context, which is hidden from people who may not read the run.

PRs: `feat/plq-975-agents-chat` (PLQ-975).

<a id="d227"></a>
## D227 (2026-12-29) One look of lists and page headers

Context: PLQ-976, the remaining screens of the calmer look (PLQ-970, D223, D224). Workflows, runs, automations, files, people and the Inbox each drew their rows in their own way, with small technical text.

Decision of the owner (2026-12-29), after the accepted mockup; changes the list look of D69 and the page title of D113:

- **A list** is one bordered, rounded group. A row has a 40 px tile or avatar, a title, one muted line in plain words, then the state in words and at most one or two actions.
- **A page** starts with its title, one short sentence under it and one main action.
- **Workflows** show what runs now first, then the workflows with their description under the name.
- **Automations** say in words when they run and what happens, with the on / off switch in the row.

Engineering choices:

- The look is in `ListGroup`, `ListRow` and `PageHeader`, so Home, Agents and Settings get it too.
- "Running now" shows up to five runs and links to all of them. It is hidden while nothing runs or a search is typed. A run says who started it and whose limit it uses (D9). Its number and version are in the tooltip and on its page.
- An automation row shows one state: the last run when it failed, waits or works, else the next run, else the last one. Whom it runs on behalf of stays at every width. The column headings are gone.
- Files are rows with a small preview; the Images view keeps its tiles, because there the picture is the point.
- The run page already had the decision on top and the steps as a list, and the Marketplace cards one action; they got only the shared sizes. Gates are still decided only on the run page (D7, D17).

Consequences: web only.

PRs: `feat/plq-976-other-screens` (PLQ-976).

<a id="d228"></a>
## D228 (2026-12-29) Review is a section of its own, and fixed rules choose what a person looks at first

Context: PLQ-977, the first part of Review (PLQ-971). Agents write more code than a person can read. The review of a result was a tab of the run page, and every changed line looked equally important.

Decision of the owner (2026-12-29), after the accepted mockup; builds on D28, D185 and D7:

- **Review** is a section under Tasks with one queue: to check, sent back, saved in the last 24 hours.
- **A person accepts.** Nothing is accepted automatically.
- **Fixed rules choose the key changes**, not the author of the code: money, sign-in, permissions, the database, removed data, weaker tests. The rest is folded as routine, and every file can still be opened.
- **After sending back**, the page shows what is new and what happened to each comment.
- **The words of the agent** are marked as its words, apart from what a program checked (D185).
- **Accept with unchecked key changes only asks**, it does not block (confirmed by the owner on 2026-12-29).

Engineering choices for the owner to review in the pull request, not owner decisions:

- **The rules prefer a false alarm to silence**, and say that they can miss something. A file that is too large to read is a key change itself. Documents, translations, styles and lock files are left out.
- **A check mark** belongs to one person and to the content of the change: it stays while the changed lines are the same and lapses when any of them differs.
- **A comment is "the lines changed" or "the lines did not change"**, never "done": Hive5 compares lines and does not judge.
- **Workflow results** are not in the queue; their gates link to the run page, the only place of that decision (D7).
- **The queue** has results the person may accept and read, changed in the last 14 days. The same results wait on Home as `result_review`.
- **On a phone** Review is under More, as in the mockup.

Consequences: migration 225 (`agent_review_marks`), three routes under `/api/agents/reviews`, a new slot `agents.review.evidence`. The card of a result in chat opens Review instead of the run page.

PRs: `feat/plq-977-review` (PLQ-977).

<a id="d229"></a>
## D229 (2026-12-29) Review answers questions on the spot, and another agent may add to it but not take away

Context: PLQ-978, the second part of Review (PLQ-971), after D228.

Decision of the owner (2026-12-29), in the issue and the accepted mockup; builds on D228, D185, D16, D7 and D5:

- **Requirements at a gate**: first the open questions with a suggested answer, then what changed since the version the last decision was about, then the acceptance criteria. The gate is still decided only on the run page (D7).
- **Another agent** looks for changes that go beyond the request. It may add something to look at. It cannot remove anything and does not approve (D5).
- **A question to the author** can be asked at a key change and at a line of code.
- **All the code** can be read in the order that is easiest to understand, starting with what the rest builds on.
- **After the second send back for the same reason** Review offers a rule, saved through the existing lessons (D16).

Engineering choices for the owner to review in the pull request, not owner decisions:

- **A person starts the second opinion** and picks the agent. Nothing runs by itself, because it uses that person's limit (D9, D18).
- **Questions and second opinions are read-only runs**: no approvals, no new version, no right to accept.
- **Added findings** reopen a key change that was already checked, because there is something new to look at.
- **The same reason** means the reason of a key change whose file had a comment, from the same person to the same agent, within 90 days. A send back with only free text does not count.
- **The rule** is a text the person can edit, and nothing is saved until they press the button. From anyone but the agent's owner it is a suggestion (D16).
- **The reading order** follows path rules and the imports visible in the changed lines.
- **Answers at a requirements gate** are plain text in the comment of the decision (its limit goes from 4,000 to 40,000 characters). A suggested answer is preselected. An open question only asks before approving, it does not block, as in D228.
- **When several people approve a gate**, the next steps get the comments of all of them, not only the last one. This applies to every approval gate.
- **Marks in the document** (`Q-1`, `Why:`, `(suggested)`) stay in English in every language. Older documents show the lines under an "Open questions" heading.

Consequences: migration 226 (three tables), four routes under `/api/agents/reviews`, one under `/api/workflows/runs`, catalog versions `feature-delivery` 0.1.2 and `prd-writing` 0.1.1. A workflow installed before 0.1.2 shows the questions, but its planning step gets the answers only after an update.

PRs: `feat/plq-978-review-deeper` (PLQ-978).

<a id="d230"></a>
## D230 (2026-12-29) Review shows how the flow changes and a recording of the steps, both as the word of an agent

Context: PLQ-979, the third part of Review (PLQ-971), after D228 and D229.

Decision of the owner (2026-12-29), in the issue and the accepted mockup; builds on D185, D189 and D228:

- **A drawing of the flow** shows which steps of the application are new and which changed. It is marked as the agent's description and links to the code.
- **A recording** of the way through the change is made by the agent while it checks the application in a browser.

Engineering choices for the owner to review in the pull request, not owner decisions:

- **The author describes the flow at the end of its work** with the tool `describe_flow`. When it did not, a person can ask for it; that read-only run uses the person's limit (D9, D18).
- **A program checks the links, not the description.** A step whose links lead to no changed file says so. Removed steps are shown too, because a removed approval matters as much as a new button.
- **A new version starts without a drawing**, so an old one is never shown as current.
- **The recording is made of pictures the browser takes anyway**, put into a WebM file on the device. No video encoder and no new dependency, about 4 pictures a second, no sound, no mouse pointer.
- **The agent asks for a recording per check.** It is stored and shown next to the acceptance criterion, like the screenshots, at most 6 MiB per screen size. It needs the same consent as browser checks (D189) and nothing more.
- **Results outside workflows** have the drawing but no recording, because they have no criteria to put it next to.

Consequences: migrations 228 (`agent_review_flows`) and 557 (`workflow_browser_checks.recording`), one route under `/api/agents/reviews`, runner feature `browser_recording` (an older device checks without recording), catalog versions `qa-tester` 0.1.3 and `implementer` 0.1.1.

PRs: `feat/plq-979-review-flow` (PLQ-979).

<a id="d231"></a>
## D231 (2026-12-30) The status bar shows one value per item, "Pays you" is gone, and edit pages follow D216

Context: PLQ-981, remarks of the owner on the calmer look (PLQ-970), with screenshots.

Decision of the owner (2026-12-30); changes D216 (more screens) and D223 (the status bar), and narrows how D9 is shown:

- **Status bar:** less on the surface.
- **"Pays: you" is not shown.** The person knows it.
- **The "…" menu** of an edit page and of a knowledge document is in the top bar, left of the search, like on the other screens.
- **A workflow run** does not move when a person switches between Overview and Diagram.

Engineering choices for the owner to review in the pull request, not owner decisions:

- **One value per item.** The bar shows the fullest limit and the fuller of CPU and memory. Every value with a warning is shown, so nothing important hides. The battery shows when it is low, another machine when it is busy, agents only when one works. The rest is in the tooltips.
- **Who pays stays** when it is somebody else or nobody, before a run or an automation starts, and in the details of a decision, because there it is a part of what a person agrees to. Who pays for a run does not change (D9).
- **The run page** has one left edge at full width in both views, like the page of an agent run (D200).

Consequences: web only. `FormBar` from `@/shell` puts `more` into the top bar.

PRs: `fix/plq-981-calmer-details` (PLQ-981).

<a id="d232"></a>
## D232 (2026-12-30) The primary button is felt again

Context: PLQ-987. D224 had replaced the felt button of D119 with a flat fill.

Decision of the owner (2026-12-30), after using the flat button; supersedes D224 for the primary button only:

- **The honey primary button** looks as before and as on the landing page: the felt fill with its texture, the dashed inner stitch, the inner highlight and the pressed inset of D119.

Consequences: `btn-primary` in `apps/web/src/styles.css`, so every honey button changes together. Text sizes, control heights and corners of D224 stay.

PRs: `feat/felt-button-sentry-logo` (PLQ-987).

<a id="d233"></a>
## D233 (2026-12-30) Home shows the apps that can be connected

Context: PLQ-988. Integrations were visible only in Settings and in the Marketplace.

Decision of the owner (2026-12-30), with a screenshot of another application:

- **At the bottom of the Home panel** are the logos of the apps that can be integrated, with the number of connected ones and an arrow.

Engineering choices for the owner to review in the pull request, not owner decisions:

- **Connected apps come first**, the others are grey. With none connected all are in colour and the row says "Connect apps".
- **All apps of the Marketplace** are shown, installed or not, so a new organization sees what it can connect.
- **A click** opens the integrations in Settings for admins. It opens the apps in the Marketplace for everybody else, and for admins while no app is installed.
- **An app the organization turned off** is not shown.

Consequences: web only. The `catalog.icon` slot has a 24 px size (`xs`).

PRs: `feat/home-connected-apps` (PLQ-988).

<a id="d234"></a>
## D234 (2026-12-30) A project shows only the Linear projects chosen in its settings

Context: PLQ-989. The owner has several projects in Linear and wants to choose which of them one Hive5 project shows. Until now a project named one Linear project by its ID, and that did not filter: with one Hive5 project every issue of the team came in.

Decision of the owner (2026-12-30): in one Hive5 project a person chooses which Linear projects are shown. Extends D36 (a Linear project = a Hive5 project) and replaces the text field of D210.

Engineering choices for the owner to review in the pull request, not owner decisions:

- **A list with many choices** in the project settings and in the wizard of a new project, read from Linear. "Issues without a project" is one of the choices. Nothing chosen means everything, as before.
- **The choice wins over the mapping.** An issue of another Linear project does not enter the project by its team, a mapping, the default project or as the only project.
- **Nothing is deleted.** Tasks of a project that is no longer chosen are hidden from boards, lists, search and counters, and come back with their comments and runs when it is chosen again. A link to such a task still opens it and says why it is not on the board.
- **A change syncs at once** and reads the issues again as far back as "First sync: days back".
- **A task still never moves to another Hive5 project** (D36). When another Hive5 project has chosen its Linear project, the task stays visible where it is, so it is not lost.
- **The Linear project is in the details of a task and in the filter of the board**, not on the card.

Consequences: migration 417 (`tasks.source_hidden`), `projects.settings.linearProjectIds`, `GET /api/tasks/linear/projects` (admins), `linear` app 0.1.1, which lists the projects; an older installed version has to be updated in the Marketplace first. The older `linearProjectId` still routes, but does not filter until the choice is saved.

PRs: `feat/linear-project-choice` (PLQ-989).

<a id="d235"></a>
## D235 (2026-12-31) More motion on the board, on workflow diagrams and in lists

Context: PLQ-991. Until now a card flew on the board only when somebody else moved it, and a diagram showed progress with a dashed line and colours.

Decision of the owner (2026-12-31): the app gets more motion, above all on the task board and on the workflow diagrams, and in other places too. Extends D173.

Engineering choices for the owner to review in the pull request, not owner decisions:

- **Every movement says something**: where a thing came from, which step works now, what changed. Loops run only where an agent works or a person is awaited.
- **The bee flies along the line** when a run moves to its next step.
- **Nothing blocks a click**, and nothing moves under `prefers-reduced-motion`; only short fades stay.
- **More space between the steps of a run** (44 px instead of 28 px) and smaller arrowheads, so the light on the line is visible.

Fixed on the way: a dropped card flew back to its old column before it showed in the new one; a card dragged between two columns could jump between them until the page stopped (the column is now the one under the pointer); a step added in the editor covered the step below.

Consequences: web only, no new dependency (`motion`, D173). Rules in `docs/DESIGN.md`, "Motion".

PRs: `feat/more-motion` (PLQ-991).

<a id="d236"></a>
## D236 (2026-12-31) One menu instead of the rail and the section panel

Context: PLQ-992. The app had two columns of navigation, a line around almost everything and the same views both in the panel and on the page. The owner compared two mockups.

Decision of the owner (2026-12-31); supersedes D223, and D113 in part:

- **One menu** in place of the rail with the section panel beside it.
- **The system font on Apple devices** (San Francisco), Inter everywhere else.
- **A slightly translucent menu, only in the Mac app.**
- **Settings are also in the application menu of the Mac app and open with ⌘,** (Ctrl+, elsewhere).
- **The limits stay at the bottom of the menu**, and when one is running out a warning also shows at the top.
- The bees and the felt honey button (D232), amber only for what waits for a person, and the motion of D235 stay.

Decision of the owner (2027-01-01), after a mockup of the menu with a slider for its transparency:

- **The menu of the Mac app is more transparent**: 60 % of the window's blur shows through instead of 38 %. The text of the menu is stronger there, so it reads on any wallpaper.
- **Automations are always visible in the menu**, not under "More".
- **The search is at the right end of the top bar**, where it was before, not in the menu.

Engineering choices for the owner to review in the pull request, not owner decisions:

- Knowledge and Files are under "More". The conversation filter is beside the project switcher. Marketplace, Help, Settings and the bell are icons at the bottom.
- The views of a section are tabs on its page at every width; the boards are in the switcher of the board, the documents on the page of Knowledge, and the steps beside the diagram.
- "Running out" means more than 80 % used, the same level that colours the meter.
- With the menu collapsed the bell is in the top bar, right of the search, and the status bar is at the bottom, so the limits are always visible.
- What waits for a person is a count on Home in the menu; agents at work and automatic decisions are not in the menu, only on Home and in the status bar.
- A menu collapsed before this change starts open once, because it now hides all of the navigation.

Consequences: web, and one item in the menu of the desktop app. The translucent menu and the item need a new version of the Mac app. Lists, the board and the chat get their calmer look later (PLQ-993, PLQ-994).

PRs: `feat/plq-992-one-menu` (PLQ-992).

<a id="d237"></a>
## D237 (2026-12-31) A runner on a server is updated from the app, with signed releases

Context: PLQ-995. A runner on a VPS had to be updated by hand on every machine, because it runs without root and cannot replace its own program.

Decision of the owner (2026-12-31): the app gets an **Update** button for such a runner, releases of hive5-core are signed, and a runner can update by itself when nothing runs, off by default.

Engineering choices for the owner to review in the pull request, not owner decisions:

- **A small root helper on the machine does one thing**: install the newest official release. A request carries no data, so neither the server nor an agent can choose a file, an address or a version.
- **The update waits for the agents**, and new runs wait in the queue until it ends.
- **The previous version comes back** when the new one does not connect within two minutes.
- **The owner of the device updates it**, admins do not (like its other settings).
- **The signing key belongs to the owner** and stays off GitHub (D168). Without a public key in `runner.sh` the helper is not installed.

Consequences: migration 847 (`runner_devices.automatic_updates`), runner feature `self_update`. A runner installed before this needs one more manual run of the installer. Updating the Hive5 server itself from the app stays out.

PRs: `feat/plq-995-runner-update` (PLQ-995).

<a id="d238"></a>
## D238 (2026-12-31) The steps of an agent open, its status line moves, and decided rows fold away

Context: PLQ-996. The run page showed that an agent ran a command, but its output was only in the raw log. The owner saw a mockup with three changes.

Decision of the owner (2026-12-31): all three, one pull request each, the steps first.

- **A step opens** to what the agent sent and what came back, with copy and "Show all"; a failed step is open from the start (PLQ-997).
- **One live status line** changes with the work and ends as the result and the time (PLQ-998).
- **A decided row** in "Needs you" confirms the decision and folds away (PLQ-999). Workflow gates are still decided only on their run page (D17).

Engineering choices for the owner to review in the pull request, not owner decisions:

- The chat work block and the run page use the same view of a tool call.
- A command, a file path, a replaced text and a written file are shown in readable form; any other input stays as JSON. The raw log keeps everything as it was sent.

Consequences: web only, no new dependency. Rules in `docs/DESIGN.md`, "Run pages".

PRs: `feat/plq-996-steps-that-open` (PLQ-997), `feat/plq-998-live-status-line` (PLQ-998), `feat/plq-999-decided-rows-fold` (PLQ-999).

<a id="d239"></a>
## D239 (2027-01-02) The device runs named commands on a result and records how they ended

Context: PLQ-1003. In the evidence pack (D185) "the tests pass" was only the word of the agent, unless a CI check covered it. D185 left room for a source "device" that nothing produced; this fills it.

Engineering choices for the owner to review in the pull request, not owner decisions:

- **An admin names the command, the approved document only refers to it.** The project environment (D182) gets up to five named commands; a criterion ends with `(Device: name)`. An unapproved document starts nothing, and the agent can neither name a command nor report its result.
- **Hive5 Core runs it, outside the agent's session**, on a clean copy of exactly the recorded version, checked against its checksum. The server takes one answer to its own question, only from the device it asked.
- **Its own word: "Passed on the device", not "Proven".** The agent wrote the code and often the tests, so this is stronger than its claim and weaker than a person or CI. D185 stays as it is: proven is a person or a named CI check. A command that fails makes the criterion failed until a person decides after it.
- **Nothing starts by itself.** The owner of the device clicks on the page of the run. Other participants see the result and its output.
- **The commands are part of the consent of D182.** Changing them asks every device owner again; environments without them keep the consent they have.
- **What could not run is "Not checked" with a reason** (no consent, offline, older version, setup failed, too long), never a failure.
- The pack still only informs the decision at the gate (D5, D7).

Consequences: migrations 575 (`workflow_command_checks`) and 848 (`runner_repo_environments.checks`), runner feature and daemon capability `command_checks` / `command-checks` (`docs/HIVE5-CORE.md` §23). Works only for results made on a device in a project with an environment.

PRs: `feat/plq-1003-device-command-evidence` (PLQ-1003).
