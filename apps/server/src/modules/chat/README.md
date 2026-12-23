# Server module: `chat`

Channels, threads and DMs for people and agents (PLAN §3). Code: `index.ts` (registration), `service.ts` (`createChat`: composes the
`ChatService` from the per-domain factories in `service/`: `access`, `channels`, `members`, `messages`, `notify`,
`search`, with shared rows and SQL in `service/core.ts`),
`agent-runner.ts` (agent turns and streaming), `actions.ts` ("Create task from conversation", "Save to
knowledge"), `routes/` (HTTP, one file per resource), `attachments.ts` + `attachment-routes.ts` (attachments), `mentions.ts`,
`transcript.ts`, `types.ts` (contract extensions).

## Data model (`migrations/100_chat_init.sql`)
- `chat_channels`: `public | private | dm | group_dm`; DMs are unique per set of participants
  (`dm_key`), channel names are unique in the org (excluding archived ones). `is_default` = the channel every
  organization member lands in (`#general`, `DEFAULT_CHANNEL_NAME`, created lazily on `GET /channels`). Lookups go by
  `is_default`, so orgs created before PLQ-487 keep their `#ogólny`; an org without a default channel adopts an existing
  `#general` (or legacy `#ogólny`) public channel instead of creating a second one; a private one keeps its kind and the
  default gets the next free name (`#general-2`).
- `chat_channel_members`: members, people and agents, `role owner|member`, `last_read_at` (unread).
- `chat_messages`: threads (`thread_id` = root), `reply_count`, `mentions` jsonb (GIN), soft delete,
  `search tsvector` (`to_tsvector('hive', body)`, GIN).
- `chat_reactions`: (message, user, emoji).
- `chat_attachments` (`101_chat_attachments.sql`): file records: who uploaded, channel, message,
  name, type (detected from the content), size, sha256, dimensions, `has_thumbnail`, the beginning of the content of text
  files (`content_text`) and `search tsvector` (name A + content C). The bytes are in the `files` service
  (space `chat`, addressed by sha256: deduplication). `chat_messages.attachments` keeps a copy of
  `Attachment[]` (order from `position`) for fast rendering.

## Attachments
- Life cycle: **uploaded** (`message_id IS NULL`, only the uploader sees it, GC after 24 h,
  max. 50 unsent per person) → **sent** (`POST …/messages {attachmentIds}` in the same
  transaction as the message; the id must be an unsent upload of the author from the same org and for this
  channel) → **deleted** (deleting the message: `deleted_at`, access is gone immediately, the bytes are removed when
  no live record points to that sha256; freshly deduplicated files (<60 s) are collected by the hourly GC).
- Download permissions = read permissions of the channel (public in the org / member of a private channel
  and DM), checked on every request: removal from the channel takes access away. No access = 404.
- Signed links (`POST /attachments/:id/link` → `?exp&sig`, HMAC with a key derived from
  `SESSION_SECRET`, default 300 s, `HIVE_ATTACHMENT_URL_TTL_S`) work without a session: the desktop app
  opens files in the system browser with them, device runners download attachments with them
  (`files.toRunAttachments`, 1 h). The signature covers the path of the specific file; deleting the message
  also invalidates signed links.
- Serving: `X-Content-Type-Options: nosniff`, CSP `sandbox` (except PDF), HTML/SVG/JS always as
  `application/octet-stream` + `attachment`, images/PDF/text/video inline (`?download=1` forces
  a download), `ETag` = sha256, `Range` requests (video), WEBP thumbnails `?thumb=1` (≤ 480 px).
- Size limit: `HIVE_ATTACHMENT_MAX_BYTES` (default 25 MiB), max. 10 files per message;
  a message may consist of files only.
- Search: `/search` also finds messages by the name and content (text files) of attachments
  (`matchedAttachmentIds` in the result); `GET /attachments` is the file browser (web module `files`).
- Agents: text files of the triggering message are pasted into the prompt (≤ 100 KB/file, 256 KB
  in total); the rest go to `agents.runAgent({ attachments })` with
  `context.inlinedAttachmentIds`: the agents module materializes them through
  `files.prepareRunInput` (images as image input, other files in
  `<workspace>/.hive/attachments/<runId>/`). `ChatService.readAttachment` reads
  the record and bytes for other modules. Transcripts show `📎 file names`.

## Mentions
Markup in the body: `@[Ala Kowalska](user:<uuid>)`, `@[Code Reviewer](agent:<uuid>)`. A plain `@slug`
of an agent or `@<the part of the e-mail before @>` of a user is turned into markup on the server side.

## Agents
- An agent mention (the agent is added to the channel) or a message in a 1:1 DM with an agent → `agents.runAgent`
  on behalf of the message author (`actingUserId`), context: `channelId`, `threadId`, `projectId`, transcript.
- **Other people's text is data** (AGENTS.md §5, PLQ-879). `renderTranscript` and the prompt builders use the shared
  `core/prompt-data.ts` (from `sdk.ts`): a body or a display name cannot close the `<transcript>` block or look like the
  header of another message, and the prompt says that only the text after the block is a request.
- **Guests in private conversations.** The membership of a DM / group DM is its identity (`dm_key`), so an agent
  mentioned in a private conversation it is not a participant of answers that one message as a
  guest (`metadata.guest = true`, `invitedBy`) in the same place (tab, thread) and does not join: a 1:1
  stays 1:1, later messages go only to the conversation's agent. The person who sent the
  message pays (PLQ-414), the run belongs to this conversation (private). For a lasting three-way conversation the UI offers
  "Create a group conversation with @Agent" (a separate group DM through `POST /dms`). `addMembers` refuses DMs.
  Migration `107_chat_dm_mention_guests.sql` fixed conversations an agent had joined through a mention
  earlier: they become group DMs of their membership (history and tabs unchanged), and the 1:1 key is
  released: "Send a message" opens a fresh 1:1.
- Reply: an agent placeholder message (`metadata.streaming = true`) in the same place (thread or
  channel), the text streamed with the `chat.message.streaming` event (throttle 120 ms), tool activity
  with the `chat.agent.activity` event, at the end `chat.message.updated` with the body and `metadata.{runId,status}`.
- Agent → agent (delegation through a mention in a reply) up to depth 3; an agent does not call itself.
- `POST /messages/:id/cancel` stops a running reply. No agents module → a system message.
- **A burst of messages → one turn (idea F4).** A person's messages to an agent in one conversation (agent +
  channel + thread / DM tab + person, `turnKey`) wait for a moment of silence: `HIVE_CHAT_BATCH_MS`
  (default 2000 ms, `0` = off; 0 by default in tests), after a message ending with "?" only
  600 ms, at most 4 windows from the first one in total. Then one turn with all the messages in the prompt
  (`metadata.batchedIds` of the reply), paid by their sender. In a channel an "and also…" from the same person without
  a new mention joins the burst. Meanwhile the event `chat.agent.batching {until}` ("… is waiting for the rest…",
  `until: null` clears it). Agent replies (delegation), answers to choice cards and owner commands (`!stop` …)
  start immediately (no window and no steering).
- **A message during a turn → steer.** Another message from the same person in the same conversation while a turn
  is running goes to the run through `agents.steerRun` (Hive5 Core and device sessions: `session.send
  {mode:'steer'}`); the message gets `metadata.agentSteer {agentId, replyId, state:'steered'}`. When
  the run cannot do that (in-process SDK → 409 `not_steerable`, the session is not up yet, a message
  with attachments): `state:'queued'` and the agent answers it right after the current turn (the marker
  goes away, `agentSteer: null`). "Stop" drops the queue. A message from another person never goes into someone else's
  turn (paid by someone else): it gets its own.

## Replies without an @mention: removed (D79)

The opt-in router (idea F3) is gone: an agent answers in a channel only when someone @mentions it.
Migration `126_chat_drop_agent_router.sql` drops `chat_channels.agent_router` and
`chat_router_decisions`; old routed replies keep their `metadata.routed`, which nothing shows.

## Choice cards (`choices.ts`, agent tool `ask_choices`)
- An agent ends its turn with a question with options A–F (2–6, label + optional description), optionally "Other answer…"
  and multiple choice. The card is a normal agent message with `metadata.choices` (`MessageChoices` from
  `@hive/contracts`); `body` is the text version (transcripts, search, notifications). It goes to the run's
  conversation: thread and DM tab (PLQ-407) like `post_message`. A run from outside the chat gets a tool error.
- Who answers: `answerBy: requester` (default): only the person the agent works for
  (`addressedTo` = acting user, also in channels); `anyone`: everyone who can write in the conversation.
  Optionally `expiresInMinutes` (`expiresAt`), after which the card takes no answers.
- `POST /messages/:id/choice` claims the card with a conditional `UPDATE` (the first answer wins,
  `metadata.choices.answer`), then publishes the answer as the person's message (`B. Postgres`,
  `metadata.choiceAnswer {messageId, agentId, keys}`, set only by the server). The runner treats it as a
  message to the asking agent (also without a mention in a channel), so the next turn starts on the limit
  of the answering person (PLQ-414 `caller`). A publishing error releases the card.
- A turn that ended with just a card (empty text) leaves no empty reply: the placeholder is
  removed (`discardPlaceholder`).

## Decision requests (PLQ-432, D30: `decisions.ts`, `decision-tokens.ts`, `decision-routes.ts`)
- One table `chat_decisions` (`123_chat_decisions.sql`) for the agent tool `request_decision` and the CLI
  `hive ask`. A decision is a choice card (`metadata.choices` with `decision {id, via, context?, tokenName?,
  cancelled?}` and `metadata.decisionId`), so it is answered wherever any card is: chat, the Notice
  Island, Inbox / Dashboard (`dashboard.decision`, kind `choice`). Without options the question is Yes / No.
- Answer: `POST /messages/:id/choice` → a conditional `UPDATE … WHERE status = 'pending' AND expires_at > now()`
  (the first one wins, later ones 409 with `details.answeredBy`), the card gets `answer`, **with no reply message**
  (`reply: null`): nothing starts an agent turn (the runner skips messages with `decisionId`). The event
  `chat.decision.changed` (answer, expiry, withdrawal) wakes up the waiters.
- Where: the run's channel / `--channel` / the token's channel; without a channel a DM (agent ↔ the person it works for;
  person ↔ `--to`). Who: `to` (handle, e-mail, id, name) or everyone who can write (in a 1:1 DM: that person).
- A card (an agent's or a decision) addressed to a person always gives them an `approval` notification (the waiting
  sound, the Island) regardless of the channel's notification level (`waitingAddressee`), plus `inbox.changed`.
- Decision tokens: `hive_dec_…`, scope `decisions:ask`, optionally one channel, HMAC in the database, shown once,
  default 90 days (max. 365), max. 50 active per person. They do not work as a session; they read only decisions
  asked by the token's owner.

| method | path | auth | description |
|---|---|---|---|
| POST | `/decisions` | decision token | `{question, options?, allowFreeText?, to?, channel?, timeoutSeconds? \| expiresAt?, context?, key?}` → `201 {decision}`; the same `key` → the same decision |
| GET | `/decisions/:id?wait=0..25` | decision token | `{decision}`; with `wait` it waits (long-poll) until it is no longer `pending` |
| GET/POST | `/decision-tokens` | session | list / `{name, channelId?, expiresInDays?}` → `201 {token, info}` |
| DELETE | `/decision-tokens/:id` | session | revoke |

CLI (`apps/server/src/cli/hive.ts`, `npm run hive -- ask …` or the `hive` bin): `HIVE_URL`, `HIVE_TOKEN`;
`hive ask "Question?" --option A --option B [--to @person] [--channel #channel] [--wait] [--timeout 10m] [--json]`;
exit codes 0 answer (or asked without `--wait`), 2 timed out, 1 error / withdrawn.

## The `chat` service (ChatService + extensions)
`postMessage` (also as an agent/system; an agent outside a public channel is added), `getThreadTranscript`,
`getChannelUserIds`, `ensureDirectChannel`, and `getChannel`, `getMessage`, `addMembers`, `canRead`.
Registers the `channel` audience resolver and the authorization of `channel:<id>` topics (previewing a public channel
without membership).

**Audience cache** (`service/audience-cache.ts`, D11). The `channel` audience resolver keeps the member list in memory so a
streamed reply does not query it for every frame. Every write to people in `chat_channel_members` goes through it: a
removal runs inside `whileRemoving` (lookups wait until it ends, a lookup already in flight is read again), an addition calls
`invalidate` after it commits, a new channel needs nothing because an empty list is never kept. Entries live at most 5 s, which bounds a
write made outside this process. Access checks (`getChannelUserIds`, `canRead`) always read the database.

**Current organization members only** (D11, D14). Rows in `chat_channel_members` stay when a person leaves the organization,
so a person who is added again is back in their channels and DMs. `getChannelUserIds` returns those rows as they are;
everything that delivers uses `getCurrentChannelUserIds` (channel member and organization member now): the audience
resolver and `notify`. Frames for named people use the audience `{ users, org }`, which the bus narrows to current
organization members. The cache is cleared by `ctx.identity.onMembershipChange`, which runs synchronously when a person is
added or removed. The removal request then rechecks the person's WebSocket topics and waits for audience lookups in flight before
it answers. A due reminder of a person outside the organization stays pending until they return, and its message preview is empty.

## HTTP (`/api/chat`, all require the `member` role in the org)
| method | path | description |
|---|---|---|
| GET | `/directory` | org users + agents (names, avatars, autocomplete) |
| GET | `/channels` | my channels and DMs with `unread`/`mentions` |
| GET | `/channels/browse?q=` | public channels (+ my private ones) |
| POST | `/channels` | `{name, kind, topic?, projectId?, members?}` |
| GET/PATCH | `/channels/:id` | details (`canManage`, `canWrite`) / `{name?, topic?, archived?, projectId?}` |
| POST | `/channels/:id/join`, `/channels/:id/leave`, `/channels/:id/read` | |
| GET/POST | `/channels/:id/members` | list / `{members: [{kind,id}]}` |
| DELETE | `/channels/:id/members/:kind/:memberId` | |
| POST | `/dms` | `{members}` → an existing or new DM (1:1 or group) |
| GET/POST | `/channels/:id/messages` | `?before=&limit=` / `{body, threadId?, clientId?, attachmentIds?}` |
| GET/PATCH/DELETE | `/messages/:id` | |
| GET | `/messages/:id/thread`, `/messages/:id/transcript?thread=0|1` | |
| POST | `/messages/:id/reactions` | `{emoji}` (toggles) |
| POST | `/messages/:id/task` | `{projectId, boardId?, title?, description?, includeThread, priority?, assignee?, startWorkflowId?}` → `tasks.createTask` (without `boardId` the project's default board; channels have no default board, D79) |
| POST | `/messages/:id/knowledge` | `{scope: org|project|user, projectId?, title?, note?, tags?, includeThread}` → `knowledge.write` |
| POST | `/messages/:id/choice` | answer to a choice card `{keys?, other?}` → `201 {message (card), reply}`; 403 when the question is for another person, 409 when already answered / expired |
| GET | `/task-options` | agents + workflows (if the workflows service provides a list) |
| GET | `/task-boards?projectId=&channelId=` | PLQ-459 (D36): `{ boards, channelBoard }` for the "Board" field of "Create task from conversation" |
| GET | `/search?q=&channelId=` | full-text (prefixes for plain queries, websearch syntax for `"…"`, `-`, `OR`), also attachment names/content |
| GET | `/attachments/config` | `{maxBytes, perMessage}` |
| POST | `/attachments` | multipart: field `file` (+ `channelId` as a field before the file or `?channelId=`) → `201 {attachment}`; 413 `file_too_large`, 429 too many unsent |
| DELETE | `/attachments/:id` | delete your own unsent upload |
| GET | `/attachments?q=&kind=&channelId=&before=&limit=` | files from readable channels (`kind`: image, media, document, other) (newest first, cursor `before` = `postedAt`) |
| POST | `/attachments/:id/link` | `{download?, thumb?}` → `{url, expiresAt}` (signed, no session) |
| GET | `/attachments/:id/:name` | download (session/bearer or signature); `?thumb=1`, `?download=1`, `Range` |

## v3 (PLAN §15.1 p.2, p.5, p.6)
Code: `reminders.ts` (reminders, contribution to the inbox and the dashboard), `presets.ts` (presets in the person's time
zone), `notifications.ts` (notification levels, following threads, "auto" mentions,
client activity), `v3-routes.ts` (HTTP). Migrations `103_chat_channel_ttl.sql`,
`104_chat_notifications.sql`, `105_chat_reminders.sql` (chat range 103–109).

### "Remind me later"
- `chat_reminders`: the owner (`user_id`), the only person who sees the reminder (others get
  404), target `message` (channel, message, thread) or `note` (needs a body), `remind_at`,
  `time_zone`, `status pending | fired | done | cancelled`, `snooze_count`.
- The server computes the presets `20m | 1h | 3h | tomorrow | next_week` in the person's IANA zone
  (`{preset, timeZone}`; "tomorrow 9:00" and "Monday 9:00" with daylight saving changes taken into account); a "custom
  date" is `{remindAt}`. A time in the past or more than 2 years ahead → 400; max. 500 active.
- The clock (`HIVE_CHAT_REMINDER_TICK_MS`, default 20 s) switches due ones to `fired` (`FOR UPDATE SKIP
  LOCKED`: safe with several instances), sends `reminder.fired`, `reminder.changed`,
  `inbox.changed` and a `kind: reminder` notification to the owner only. `fired` stays "to
  do" until the owner snoozes it (`snooze`), marks it done or deletes it.
- Deleting a message → its reminders become `cancelled`. The message preview (`preview`) only when the
  owner can still read the channel.
- Service for other modules: `ctx.services.optional('chat')?.reminders` (`ChatRemindersService` in
  `types.ts`: `list`, `due`, `get`, `create`, `snooze`, `complete`, `remove`). `chat.reminders`
  contributors for the inbox (`inbox`: due ones; in the "Reminders" tab also scheduled ones) and the
  dashboard (`counters.reminders = {due, next}`).

### Temporary channels
- `chat_channels.ttl_days` (1–365, only public/private channels, not the default one),
  `last_activity_at` (a message from a person or an agent, "Extend"; system messages do not count),
  `archive_reason manual | ttl`, `template_slug`. `Channel.expiresAt` = last activity + TTL.
- The sweeper (`HIVE_CHAT_TTL_SWEEP_MS`, default 10 min) archives expired channels
  (the condition is checked in the UPDATE itself), leaves a system message and emits
  `chat.channel.updated` + `chat.channel.expired`. Archive: read-only, still in search;
  restored by the channel owner or an admin (`PATCH {archived:false}`: the counter starts again).
  Manual archiving and restoring also leave a system message.
- "Extend" (`POST /channels/:id/extend`): every member with write permission; changing the length
  (`ttlDays`) only for managers.

### Quiet notifications
- `chat_channel_members.notification_level all | mentions | none` (NULL = default: DM "all",
  channels "mentions"); the decision is made by `shouldNotify` from the contracts.
- `chat_thread_subscriptions` (`following | muted | none`, `explicit`): the author of a reply, the author of the thread
  and the people mentioned follow automatically; a person's own choice (`explicit`) is never overwritten.
- "Also send to channel": `chat_messages.also_sent_to_channel`: the reply is also on the channel timeline and
  counts towards unread.
- "Auto" mentions (`Mention.auto`): workflow/automation messages (`metadata.workflowRunId |
  automationId | automationRunId`) marking `onBehalfOf` and `metadata.autoMentionUserIds` of
  non-human messages: rendered like a mention, but they do not notify and do not count as mentions.
- Notification kinds: `mention`, `dm`, `thread` (followed thread), `system` ("everything" channel),
  `reminder`. Each has `activeElsewhere` and `activeClientIds`: clients (tab, window, phone)
  report activity with `POST /activity {clientId}`; window 2 min. A client shows a native
  notification only when no OTHER client was active.

| method | path | description |
|---|---|---|
| GET | `/reminders?status=active|due|pending|done|all` | my reminders + `summary {due, next}` |
| GET | `/reminders/summary` | `{due, next}` |
| POST | `/reminders` | `{target, note?, remindAt}` or `{target, note?, preset, timeZone}` |
| GET/PATCH/DELETE | `/reminders/:id` | `PATCH {note?, remindAt?, status?: pending|done}` |
| POST | `/reminders/:id/snooze` | `{remindAt}` or `{preset, timeZone?}` |
| POST | `/reminders/:id/complete` | |
| PUT | `/channels/:id/notifications` | `{level: all|mentions|none|null}` |
| GET/PUT | `/messages/:id/subscription` | `{state: following|muted|none}` (any message of the thread) |
| POST | `/channels/:id/extend` | `{ttlDays?}` |
| POST | `/activity` | `{clientId}` → 204 |
| POST | `/channels`, PATCH `/channels/:id` | also `ttlDays` |
| POST | `/channels/:id/messages` | also `alsoSendToChannel` (thread replies only) |

## Private conversation tabs (PLQ-407)
Code: `conversations.ts`, migration `106_chat_conversations.sql`.
- A DM / group DM can have several separate conversations, each with its own history. `chat_conversations` (shared:
  title, `title_source auto|manual`, archive) + `chat_conversation_members` (per person:
  `last_read_at`, `hidden_at` = closed tab). `chat_messages.conversation_id` NULL = the "Main"
  tab: the existing history stays without a data migration. Thread replies inherit the tab of the
  root.
- Title: the person's first message in the tab (`autoTitle`, a heuristic without a model call); an empty
  title on rename goes back to the automatic one.
- Unread: `ChannelSummary.unread/mentions` = the main tab + open (not archived)
  tabs, each with its own read position. `POST /channels/:id/read {conversationId?, allTabs?}`.
- A new message reopens a tab closed by anyone. People do not write to an archived tab
  (400) until someone reopens it.
- Agents: the transcript only from the tab, the reply in the same tab, `context.conversationId` (the
  `post_message` tool writes to this tab) and `context.conversationKey = chat:<channel>:<tab|main>`: the
  agents module resumes a separate provider session per tab (agent + channel + tab + person). Agent memory
  stays shared.
- Links: `?c=<tab id>` (notifications, search); the client also opens the right tab for
  older `?message=` links (it asks about the message).
- Events: `chat.conversation.created`, `chat.conversation.updated` (closing a tab: only to
  that person), `chat.conversation.deleted`.
- Delete (PLQ-638, D88): `DELETE /conversations/:id` removes a tab for good, only when the caller
  is the only person in the DM (the others are agents). Its messages, thread replies, attachments
  (the stored bytes when nothing else uses them; younger than 60 s: at the next sweep) and
  decision requests go; the agents service (`eraseConversationRuns`) removes the content of its
  runs and keeps their usage and cost (D11). Refused with 409 `conflict`, key `conversationRunActive` while a
  run of the tab has not finished. Audited as `chat.conversation.delete` (counts only). The main
  tab is the DM itself and is never deleted.

| method | path | description |
|---|---|---|
| GET | `/channels/:id/conversations` | `{main: {unread, mentions, …}, conversations: ChatConversationSummary[]}` (also closed and archived ones) |
| POST | `/channels/:id/conversations` | `{title?}` → new tab |
| PATCH | `/conversations/:id` | `{title?, archived?, hidden?}` |
| DELETE | `/conversations/:id` | delete for good (only alone with agents; 204) |
| GET/POST | `/channels/:id/messages` | `?conversation=<id>` / `{conversationId}` |

## Known gaps
- `/task-options` lists workflows through `workflows.listDefinitions(orgId)`; `chat.listChannels(orgId)` serves other modules' pickers.
- The agents module still has to use `files.prepareRunInput` / `files.toRunAttachments` for
  `RunAgentOptions.attachments` (images as image blocks, files in the workspace, `RunnerJob.attachments`).
- Agents cannot attach files to their replies themselves yet (uploads are per user).
- `ChatService.reminders` and `ChatService.createChannel` are declared in `types.ts` (declaration
  merging): to be moved to `packages/contracts/src/services/chat.ts`; the `activeElsewhere` /
  `activeClientIds` notification fields: to `HiveNotification`.
- `files` in `HiveServices` is declared by `modules/files/types.ts` (declaration merging):
  to be moved to `packages/contracts/src/services/registry.ts`.

## Agent ↔ agent chains (F12) and orphan replies (F7)

- Every agent reply carries `metadata.chainId` (the human message the chain started from) and the run context gets
  `chainId`. Before starting runs for agents mentioned by an agent reply the runner asks
  `agents.checkChain`; a refused chain waits on the brake card, and `agent.chain.continued` starts the waiting
  runs (`AgentRunner.continueChain`). `MAX_AGENT_DEPTH` (24) is only a hard ceiling behind the brake.
- Batched bursts (F4) are human turns: they start a chain (root = the last message of the
  burst) and are never braked; only replies that call other agents are. A paused run takes no steering
  (`409 run_paused`): the person's follow-up is queued for the next turn.
- PLQ-433: while a plan-first run waits for its plan to be approved its reply carries `metadata.planWaiting`
  (from `agent.plan.changed`), shown as "Plan waiting for approval".
- While a run is paused near the limit its reply carries `metadata.limitPaused` (the text streamed so far is
  stored), so the chat shows "Paused at the limit, waiting for a decision" instead of "Writing a reply…".
- A run that outlives its chat turn (paused near the limit, then the server restarted) still finishes its reply:
  `agent.run.finished` → `finishOrphanReply` fills the streaming placeholder.
