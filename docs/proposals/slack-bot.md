# Proposal: Slack bot for Hive5

Status: proposal for the owner's decision (PLQ-484). Nothing here is decided yet. After the owner
picks the scope and answers the open questions (section 12), a `Dn` entry goes into
`docs/decisions.md` and the implementation is split into separate issues.

## 1. Problem and goal

From the issue: people want to work with Hive5 without opening the app. Concretely:

- ask an agent for work from Slack (a bot mention or a `/hive5` command) and follow the answer
  and progress in the Slack thread;
- resolve agent approvals, choice cards, `request_decision` and plans ("Plan first") with
  buttons in Slack;
- get notified about what waits for a person (like the Notice Island), with a link to Hive5;
- see state: active work, limits, tasks; create a task from a Slack message;
- link a Slack account to a Hive5 account and Slack channels to Hive5 channels / projects.

Rules that must stay true: the caller pays (D9), DM privacy (D11), an agent never replaces a
required human approval (D5), stop rules and autonomy levels behave as in the app (D25, D32, D33,
D35), and content from Slack is untrusted data (`AGENTS.md` §5).

The guiding principle of this proposal: **Slack is a remote control and a notification channel,
not a second Hive5.** Every action from Slack is executed by the Hive5 server as the linked
person, through the same services and permission checks as the app. Slack may always narrow what
happens (stop, reject, cancel); anything that widens what an agent may do, or that the decisions
reserve for the app, stays in Hive5 and Slack shows a link.

## 2. What exists today (relevant pieces)

| piece | where | why it matters |
|---|---|---|
| Chat pipeline (channels, DMs, mentions, threads) | `apps/server/src/modules/chat` | a Slack mention becomes a Hive5 chat message, so agents run through the normal path |
| Payer resolution | `packages/contracts/src/payer.ts` (`resolveRunPayer`, D9) | the payer is the author of the triggering message, so the Slack user must map to a Hive5 user |
| Tool approvals, rules, autonomy, stops | `decideToolPermission` (D25, D32, D33), `agents/permission-rules.ts`, `agents/autonomy.ts`, `agents/stop-rules.ts` | Slack never adds a path around this single decision point |
| Decision requests | `chat_decisions`, `request_decision`, `POST /api/chat/decisions` (D30) | first answer wins (conditional update); a natural fit for Slack buttons |
| Plans | `agents/plans.ts` (D35) | decided only by the person behind the run or an admin **in an app session** |
| Workflow gates | `GateDecision` (D7) | decided only on the run page |
| Limit pause, chain brake | D19 | cards with "Continue now", "Hand off…", "Continue (+N)", "Stop the chain", "Cancel" |
| Notifications | bus event `notification` with `{ users }` audience, `HiveNotification` with `activeElsewhere` hints (`docs/ARCHITECTURE.md`) | the source for Slack notifications |
| Integrations with webhooks | `POST /api/plugins/<app>/webhook?org=<orgId>` (automations), plugins `github`, `linear`, `sentry` | existing pattern for an inbound endpoint and stored integration secrets |
| Project model (D36) | `projects`, boards, project repositories; `task_channel_boards` (a channel's default board) | a Slack channel reaches a project and a default board through its Hive5 channel; tasks land on a board and may name a repository |
| Repository routing (D36) | run repository → task repository → board default → project's only repository, otherwise `request_decision` | a run started from Slack is a start without a UI, so an ambiguous repository becomes a choice card the person answers in Slack |
| Audit | `audit(entry)` → `audit_log` | every Slack action is audited with its source |

There is no Slack code today; `packages/contracts/src/approval-risk.ts` only classifies a tool named after `slack` as
"external".

## 3. v1 scope

### 3.1 In v1

1. **Install**: an org admin connects one Slack workspace to one Hive5 org (section 5).
2. **Account linking**: each person links their Slack user to their Hive5 account with a
   two-sided confirmation (section 6.2). Without a link the bot does nothing for that person.
3. **Notifications in the bot's Slack DM** for things that wait for the linked person:
   tool approvals, decision requests, plan cards, workflow gates, limit pause, chain brake,
   mentions. A short summary plus "Open in Hive5". Per-person opt-in, off by default.
4. **`/hive5` command** (answers are ephemeral, visible only to the caller):
   - `/hive5 status`: my active runs, what waits for me, my own limit windows (5-hour and
     weekly, the same numbers the app shows to me);
   - `/hive5 tasks`: tasks assigned to me (top N, link to the board);
   - `/hive5 link` / `/hive5 unlink`;
   - `/hive5 help`.
5. **Mentions in linked channels**: `@Hive5 <text>` (the channel's default agent) or
   `@Hive5 @agent-name <text>` in a Slack channel linked to a Hive5 channel starts the agent run
   as the linked person. Progress and the final answer go to a Slack thread (section 7).
6. **Decisions from Slack, limited set** (section 8): `request_decision` choice cards, low and
   medium risk tool approvals of the acting person, and the narrowing actions ("Stop the
   chain", "Cancel", "Reject").
7. **Create task from message**: a Slack message shortcut "Create Hive5 task" opens a modal
   (project, board, repository when the project has more than one, title), prefilled from the
   linked Hive5 channel as in section 6.3; the Slack message text is stored as quoted, untrusted content with a
   permalink back to Slack.

### 3.2 Not in v1

- Mirroring whole Slack channels into Hive5 or Hive5 channels into Slack (only runs started from
  Slack are answered in Slack).
- Running agents from the Slack DM with the bot (see D11 discussion in section 9; open question).
- Thread follow-ups without a new `@Hive5` mention (needs `channels:history`, section 5.2).
- Plan approval, workflow gate decisions, high-risk and stop-rule approvals, "Always allow"
  rules, autonomy level changes, "Continue (+N)" and "Continue now" from Slack.
- Link unfurling of Hive5 URLs (would put Hive5 content into Slack previews).
- Files and attachments from Slack passed to agents.
- Slack Connect (externally shared) channels, Enterprise Grid, several workspaces per org.
- An App Home dashboard (possible later; `/hive5 status` covers v1).

## 4. Where the code lives

Recommendation: a new **server module `slack`** (its migrations would get a
sub-range of the "other modules 800-999" range in `AGENTS.md` §4 that is still unassigned, for
example slack 900-909; no other module or open PR uses 9xx today), plus a small settings page in `apps/web` through the existing settings
slots. Reasons:

- it must call other modules' services (`ChatService` to post a message as a user, approvals,
  decisions, plans, tasks, notifications) through `ctx.services` and listen to bus events; that is
  the module contract (`AGENTS.md` §3);
- the Slack Web API calls are a few `fetch` requests (`chat.postMessage`, `chat.update`,
  `chat.postEphemeral`, `conversations.open`, `conversations.info`, `views.open`, `oauth.v2.access`,
  `auth.test`), so no new dependency is needed.

Alternative: a code plugin `plugins/slack/1.0.0` such as `linear`. It fits the "integration" mental
model and the existing webhook route, but the plugin context would need new hooks into chat,
approvals and decisions. This is open question Q1.

The module only adds an adapter. It never re-implements payer, permission, privacy or decision
logic: it calls the same service methods as the app and passes a provenance
`{ via: 'slack', teamId, slackUserId }` for the audit log.

## 5. Slack app, scopes and permissions

### 5.1 Distribution and transport

Hive5 is self-hosted, so the recommendation is **one Slack app per Hive5 installation**, created
by the admin from an app manifest that Hive5 generates (Settings → Integrations → Slack shows the
manifest with the right URLs). It is installed into one workspace with OAuth v2; Hive5 stores the
bot token as an integration secret (never logged, never sent to the web UI after saving).

Two transports, the admin picks one:

- **HTTP endpoints** (default when the server has a public URL): Events API, interactivity and
  the slash command all post to one URL, e.g. `POST /api/slack/events?org=<orgId>`, dispatched by
  payload type.
- **Socket Mode** (for servers without a public URL, e.g. reachable only over Tailscale): the
  server opens an outbound WebSocket with an app-level token (`connections:write`). No inbound
  endpoint. Open question Q2 whether v1 needs it.

### 5.2 Scopes

Bot token scopes requested in v1 (the minimum for section 3.1):

| scope | used for |
|---|---|
| `app_mentions:read` | receive `@Hive5` mentions in channels the bot was invited to |
| `chat:write` | post and update the bot's messages (threads, notifications, cards) |
| `commands` | the `/hive5` slash command and the message shortcut |
| `im:write` | open the bot's DM with a linked person for notifications |
| `channels:read`, `groups:read` | read the name, privacy and `is_ext_shared` flag of a channel when linking it |
| `users:read` | show Slack display names in Hive5 settings and resolve `<@U…>` mentions in the text |

Deliberately **not** requested:

- `channels:history`, `groups:history`, `im:history`, `mpim:history`: the bot does not read
  messages that do not mention it. This also keeps D18 true (no answering without a mention).
- `chat:write.public`: the bot posts only where it was invited.
- `users:read.email`: accounts are not matched by email (section 6.2).
- `files:read`, `links:read`, `links:write`, `reactions:*`, `admin.*`, any user token scope.

Event subscriptions: `app_mention`, `app_uninstalled`, `tokens_revoked`. Interactivity:
`block_actions`, `view_submission`, the message shortcut. Slash command: `/hive5`.

### 5.3 Request security

- Every inbound HTTP request is verified with the signing secret (`X-Slack-Signature`,
  `v0` HMAC-SHA256 over the raw body and `X-Slack-Request-Timestamp`), with a 5-minute window and
  a constant-time compare. Unverified requests get 401 and no further processing.
- Replay and retry protection: `event_id` / `trigger_id` / action ids are deduplicated
  (Slack retries with `X-Slack-Retry-Num`).
- Slack expects an answer within 3 seconds: the endpoint acknowledges at once and the work runs
  asynchronously; long answers go through `response_url` or `chat.postMessage`.
- `team_id` in the payload must match the installed workspace of the `org` in the URL; a payload
  from another workspace is refused.
- `app_uninstalled` / `tokens_revoked` mark the workspace as revoked; every later action answers
  "The Slack integration is turned off".
- Admin kill switch in Hive5: disabling the integration stops all inbound handling at once.

## 6. Linking model

### 6.1 Workspace ↔ org

One Slack workspace per Hive5 org and one org per workspace in v1. Stored as
`slack_workspaces (org_id, team_id unique, bot_user_id, token secret ref, installed_by,
installed_at, revoked_at)`. Only an org admin installs, reinstalls or removes it.

### 6.2 Slack user ↔ Hive5 user

The link must prove control of both accounts; matching by email is not enough (a
matching email proves nothing about who controls the Hive5 account, and Slack profile emails can
be changed by workspace admins on some plans).

1. The person runs `/hive5 link` in Slack.
2. The bot answers ephemerally with a one-time link to Hive5 (random token, stored hashed, valid
   10 minutes, bound to `team_id` + Slack `user_id`, single use).
3. The person opens it in a browser where they are signed in to Hive5 (an app session; personal
   API tokens are refused). The page shows "Link Slack account @name in workspace <workspace>
   to the Hive5 account <Hive5 user>?" and the person confirms.
4. Hive5 stores `slack_user_links (org_id, team_id, slack_user_id, user_id, linked_at,
   revoked_at)`, unique per Slack user and per Hive5 user in the org, audits it and confirms in
   Slack.

Unlinking: `/hive5 unlink` in Slack, or Settings → Profile → Slack in Hive5; an admin can remove
any link (audited). On every Slack action the server resolves the link **and** re-checks current
org membership; a removed member's link is inert.

An unlinked Slack user who mentions the bot gets one ephemeral "Link your account: /hive5 link" and
nothing runs. The bot never runs anything on another account (D9, no silent fallback).

### 6.3 Slack channel ↔ Hive5 channel (and project)

`slack_channel_links (org_id, team_id, slack_channel_id unique, hive_channel_id,
default_agent_id nullable, created_by, created_at)`. Everything project-related comes from the
Hive5 channel, so there is no separate project, board or repository link:

- the **project** is the Hive5 channel's project (`chat_channels.project_id`);
- the **board** for tasks created from Slack is the channel's default board
  (`task_channel_boards`, D36), otherwise the person's last board, otherwise the project's default
  board, exactly as in the app's create-task dialog;
- the **repository** of a run follows the D36 routing order. Slack is a start without a UI, so
  when the repository is still ambiguous the agent asks with `request_decision` (D30) and the card
  reaches the person in the Slack thread (section 8); the worktree is created only after the
  choice. A Slack mention never names a repository by free text in v1 (open question Q11).

- Created in Hive5 by an org admin or a manager of the Hive5 channel; the bot must already be a
  member of the Slack channel.
- Refused for Slack Connect channels (`is_ext_shared`), for Slack DMs and group DMs, and for Hive5
  DMs and group DMs (D11, D14).
- Audience mismatch: Slack channel members and Hive5 channel members are different sets. Whoever
  links the channels confirms "Agent answers to Slack messages are visible to every member of
  the Slack channel". Proposed rule: a private Hive5 channel may be linked only to a private Slack
  channel (open question Q5).
- Only runs started from Slack are answered in Slack. Work started in the Hive5 app is not
  mirrored.

## 7. Starting work from Slack

Flow for `@Hive5 [@agent] <text>` in a linked channel:

1. Verify the request, resolve the Slack user to a Hive5 user (section 6.2). The person must be
   allowed to write in the linked Hive5 channel and to call the agent ("who may call me", D5);
   otherwise an ephemeral refusal.
2. Post the text into the linked Hive5 channel **as that person** through `ChatService`, with
   `metadata.source = { kind: 'slack', teamId, channelId, ts, permalink }`. From here the normal
   pipeline runs: the agent joins on mention (channels), the payer is the message author (D9),
   the channel's "Plan first" default applies (D35), autonomy, rules and stops are decided by
   `decideToolPermission` unchanged (D25, D32, D33), the chain brake applies (D19).
3. The bot posts one message in a Slack thread under the mention: agent name, a status chip in
   text ("Working", "Waiting for you", "Done", "Stopped"), and "Open in Hive5". It is updated
   with `chat.update` at most every 10 seconds.
4. When the run ends, the final answer text is posted in the thread, cut to Slack's limits with
   "Full answer in Hive5". Tool calls, tool output, transcripts and the live stream are **not**
   posted to Slack.
5. If the payer's limit is exhausted or the account is missing, the run is blocked as in the app
   and the caller gets an ephemeral message with a link to "Hand off…" in Hive5.

A follow-up in the Slack thread needs a new `@Hive5` mention in v1 (the bot does not read thread
messages without `channels:history`). The follow-up continues the same Hive5 thread.

Note on memory (D10): a channel run reads the caller's personal memory, and its answer is visible
to the whole Slack channel. This is the same exposure as in a Hive5 channel, but the audience is
the Slack channel; the link confirmation in section 6.3 says so.

## 8. Decisions from Slack

The bot is not an agent and never decides anything itself. A Slack button only relays a click by
the linked person; the server looks up the item by an opaque id, re-checks at click time who may
decide (D17, D30), applies the same conditional update as the app, and audits it with
`via: 'slack'`. Button values are never trusted for anything but the lookup.

| item | in Slack (v1) | why |
|---|---|---|
| `request_decision` choice card (D30) | **buttons**, in the addressee's bot DM, or in the Slack thread when the card has no `to` (only linked people who may write in the Hive5 conversation can answer). First answer wins; a late click gets "Already answered by <name>" | a person's answer, same rules as the app; it never replaces a required approval (D5) |
| tool approval, low or medium risk (D17) | **"Approve" / "Reject"** in the acting person's bot DM only, with a confirmation modal that shows the tool and its input; only for runs that are not private DM runs | the acting person decides, as in the app. Admins deciding for others stay in the app |
| tool approval, high risk or stop rule (D17, D33) | **"Reject"** and an "Open and decide" link | press-and-hold has no Slack equivalent; rejecting only narrows |
| "Always allow…" rule (D25) | not offered | widens what an agent may do; only from the app card |
| plan card (D35) | **"Reject"** and an "Open and decide" link | D35 allows plan approval only in an app session; changing that needs a new decision |
| workflow gate (D7) | summary and an "Open and decide" link | D7: gates are decided only on their run page |
| limit pause (D19) | **"Cancel"** and a link for "Continue now", "Hand off…", "Resume after renewal" | continuing spends money; cancelling only narrows |
| chain brake (D19) | **"Stop the chain"** and a link for "Continue (+N)" | same |
| autonomy level, stop rules (D32, D33) | not offered | settings, not decisions |

Whether low and medium risk tool approvals may be approved from Slack at all is open question Q3.
If the owner says no, v1 offers only "Reject" plus the link for every approval.

When an item is decided anywhere (app or Slack), the Slack message is updated to the outcome
("Approved by <name> in Hive5") so a stale button cannot be used; a click on a decided item
is answered from the server state, not from the message.

## 9. Notifications

- Source: the existing `notification` bus event with a `{ users }` audience. The module subscribes
  and forwards selected items (approval, decision, plan, gate, limit pause, chain brake, mention)
  to linked users who switched Slack notifications on (per person, off by default; per-kind
  toggles in Settings → Notifications). Today's `NotificationKind` is coarser (`approval`,
  `workflow`, `agent`, `mention`, ...), so phase 2 either adds an item reference to
  `HiveNotification` (shared contract, changed with every caller) or looks the item up from the
  notification link; the module never parses titles.
- If the notification says the person is active in the Hive5 app (`activeElsewhere`), Slack waits
  60 seconds and sends only if the item is still open.
- Content is a title, a one-line summary and "Open in Hive5". For items that belong to a **private
  DM or group DM run** the Slack message carries **no content**: only "<Agent> is waiting for your
  decision in a private conversation" and the link. Reason (D11): a Slack DM is stored by Slack and, on
  some Slack plans, can be exported by Slack workspace admins, who are not members of the Hive5
  conversation.
- The same reason is why v1 does not run agents from the Slack DM with the bot (open question Q4):
  the answer would be DM content stored outside Hive5.
- Notifications are rate-limited per person (e.g. a digest after 10 messages in 10 minutes).

## 10. Untrusted Slack content

- **The linked person's own message** is their instruction, the same as typing it in Hive5. It
  gives the run exactly the authority that person has in the app, never more.
- **Everything else from Slack is data**: other people's messages quoted in a task, the Slack
  message used by "Create Hive5 task", channel names, display names, profile fields, link
  previews. It is stored and shown as quoted third-party content, never put into a prompt as an
  instruction, and never grants authority or approves anything.
- Input handling: Slack mrkdwn is converted to plain text; `<@U…>` becomes a display name, not a
  Hive5 mention of an agent (only the explicit `@agent-name` after `@Hive5` picks an agent);
  links are kept as text and never fetched by the bot; text is bounded (e.g. 8,000 characters);
  files and attachments are ignored in v1.
- Loops: messages from bots (`bot_id`, including Hive5's own bot) and from other apps are
  ignored, so no agent chain can run through Slack. Editing or deleting a Slack message does not
  change a run that already started.
- Slack Connect and external users are refused; guests are allowed only if linked to a Hive5
  member.
- Output to Slack: agent text is agent output, so it is escaped before posting: `&`, `<`, `>` are
  escaped, `<!channel>`, `<!here>`, `<!everyone>` and user group mentions are neutralised, and
  unfurling is off (`unfurl_links: false`, `unfurl_media: false`). Agent messages carry an
  "Agent answer" context line so nobody mistakes them for a person.
- Proposed safety cap (open question Q6): runs started from Slack never use the **Full** autonomy
  level; if Full applies, they run as **Auto**. Rationale: a Slack session is easier to lose than
  a Hive5 app session (shared devices, Slack admins can reset Slack passwords), and the default
  must not widen what an agent may do.

## 11. Rollout plan

Each phase is a separate issue and PR, behind the org-level opt-in (off by default, safe
defaults rule):

0. **Decision**: the owner answers section 12; `Dn` in `docs/decisions.md`.
1. **Install and linking**: app manifest generator, OAuth install, signature verification,
   `slack_workspaces`, `slack_user_links`, `/hive5 link|unlink|help|status`, settings pages,
   audit. Tests with a fake Slack (signed fixtures, no network).
2. **Notifications**: bus subscriber, per-person opt-in, D11 redaction, update-on-decided,
   rate limit.
3. **Channel linking and mentions**: `slack_channel_links`, the run flow of section 7, thread
   status updates, output escaping.
4. **Decisions from Slack**: the table in section 8, with tests that each disallowed path
   (plan approval, gate, high risk, rules, continue) has no handler.
5. **Create task from message** shortcut and `/hive5 tasks`.
6. Later, on request: Socket Mode (if not in phase 1), App Home, thread follow-ups without a
   mention, more workspaces per org.

Pilot in the owner's own workspace after phase 3; the owner accepts each phase on the real stack
(the PR says which steps were checked against real Slack and which only against fixtures).

Migrations: numbers inside the chosen module range, picked per phase PR (none in this proposal).

## 12. Open questions for the owner

1. **Q1. Module or plugin?** A server module `slack` (recommended, needs a new sub-range such as 900-909) or a
   code plugin such as `linear`?
2. **Q2. Transport.** Is the production server reachable from Slack over a public URL, or does
   v1 need Socket Mode?
3. **Q3. Tool approvals from Slack.** May the acting person approve low and medium risk tool
   calls from Slack (recommended), or only reject from Slack and approve in the app?
4. **Q4. Slack DM with the bot.** Only commands and notifications (recommended for v1, because of
   D11), or also running agents there as the person's private conversation?
5. **Q5. Channel privacy pairing.** May a private Hive5 channel be linked only to a private Slack
   channel (recommended)? May a public Hive5 channel be linked to a private Slack channel?
6. **Q6. Autonomy cap.** Should runs started from Slack be capped at Auto (recommended), or follow
   the person's level exactly as in the app?
7. **Q7. Plans from Slack.** Keep D35 as is (plan approval only in the app, Slack can reject) or
   allow "Approve plan" from Slack (needs a new decision superseding part of D35)?
8. **Q8. Language of bot messages.** Follow the linked person's Hive5 language setting
   (`UserSettings.locale`, English by default, Polish as a translation; recommended, so bot texts
   use `en` / `pl` strings, like the app once its translation files exist), or always English?
   Messages that several people see (thread status in a channel) are in English, the default UI
   language; Hive5 has no org-level language setting today.
9. **Q9. One workspace per org.** Enough for v1, or do you need several Slack workspaces for one
   Hive5 org (or one workspace for several orgs)?
10. **Q10. Thread follow-ups.** Is a new `@Hive5` mention for every follow-up acceptable in v1, or
    should the bot read replies in its own threads (adds `channels:history` and `groups:history`,
    which let the bot read every message in channels it is in)?
11. **Q11. Repository choice from Slack.** Is the D36 routing plus a `request_decision` card enough
    (recommended), or should `/hive5` and mentions accept an explicit repository (for example
    `@Hive5 @agent repo:<name> <text>`)?
