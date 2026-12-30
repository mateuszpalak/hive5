# Server module: `a2a` (Agent2Agent protocol)

A2A **v1.0** (Linux Foundation spec, https://a2a-protocol.org/v1.0.0/specification/) with **v0.3
compatibility**, built on the official `@a2a-js/sdk` 1.3 (framework-agnostic handlers mounted on
Fastify, no Express). Migrations 850–869 (`850_a2a_init.sql`, `853_a2a_scoped_tokens.sql`). Web UI: `apps/web/src/modules/a2a`
(Settings → Integrations → A2A agents).

## 1. Hive5 agents as A2A servers

| what | where |
|---|---|
| Agent Card | `GET /a2a/<orgSlug>/<agentSlug>/.well-known/agent-card.json` (also `…/agent.json`) |
| JSON-RPC endpoint | `POST /a2a/<orgSlug>/<agentSlug>` |

- Publishing: `a2a_exposures` (admin only, `PUT /api/a2a/exposures/:agentId {enabled, cardPublic?, skills?}`).
  Skills in the card come from the agent's skills (names/descriptions from installed marketplace
  skills) unless overridden; an agent without skills advertises one skill = the agent itself.
- Version negotiation like the SDK's Express binding: `A2A-Version: 1.0` → v1.0 card / methods
  (`SendMessage`, `SendStreamingMessage`, `GetTask`, `ListTasks`, `CancelTask`, `SubscribeToTask`);
  no header or `0.3` → v0.3 card (with `supportedInterfaces` embedded) and v0.3 methods
  (`message/send`, `message/stream`, `tasks/get`, `tasks/cancel`, `tasks/resubscribe`).
  Streaming = SSE. Push notifications: not supported (`capabilities.pushNotifications: false`).
- Auth: `Authorization: Bearer <A2A token>` (`tokens.ts`, `a2a_tokens`, D157) of a member of the agent's
  org. A token opens one agent on `/a2a/*` and nothing on `/api`, lives at most 90 days, and is revoked when
  its owner leaves the org. A token made before the owner's last password change is not valid (D161, D150):
  `tokens.ts` compares it with `users.password_changed_at`, so a change in Settings, the first Google sign-in
  that clears a password and the operator's `password:reset`, which runs outside the server, all end it in
  the same commit, with no event to lose. A run it already started goes on for its owner, who can stop it in
  Hive5; the old token can no longer read or cancel it, but a stream opened before stays open until the run ends. `GET|POST /exposures/:agentId/tokens`, `DELETE …/tokens/:tokenId`: members
  see and revoke their own, admins all of the agent. A general API token is refused, except the ones that
  were valid when migration 853 ran (`a2a_legacy_api_tokens`); each use of one is logged as a warning. 401 → JSON-RPC code `-32040`, 403 → `-32043`. The card is public
  unless `cardPublic = false` (then it needs the same token).
- Execution: `ctx.services.agents.runAgent(agentId, { actingUserId: <token owner>, context:
  { workspace: 'none', conversationKey: 'a2a:<contextId>', a2a: {...} }, idempotencyKey })`:
  one A2A context = one resumable Hive5 conversation. Status mapping: run start → `working`
  (`hiveRunId` in metadata), agent text messages / approval requests / waiting for a device →
  `working` status messages, `succeeded` → artifact "Answer" (markdown) + `completed`,
  `failed` → `failed`, `cancelled` → `canceled`, empty input → `rejected`. Hive5 approvals
  (`blocked`) stay `working` for the client: they are answered in Hive5 by the token owner.
- Tasks: `a2a_server_tasks` = the SDK `TaskStore`, scoped to (agent, token owner); other users get
  "task not found". Event buses are in-process (DefaultExecutionEventBusManager), so `CancelTask`
  / resubscribe of a running task work on the same server process. At boot, running tasks are
  marked failed ("Interrupted by a Hive5 server restart").

## 2. Remote A2A agents ("remote agents"): client

- `a2a_remote_agents`: card URL (base URL → `/.well-known/agent-card.json`, falls back to the
  legacy `/.well-known/agent.json`), card summary + normalised v1.0 card JSON, auth
  (`none` | `bearer` | `api_key` header; secrets AES-256-GCM with a key derived from
  SESSION_SECRET, never returned), status `ok | unreachable | auth_failed | invalid_card`.
- Outbound calls use `guardedFetch` (`apps/server/src/core/net-guard.ts`): the address is checked when the
  connection opens, so the checked address is the one used. An agent with a token or an API key needs an
  https card URL unless its host is in `HIVE_A2A_ALLOWED_PRIVATE_HOSTS`.
- Calls go through the SDK `ClientFactory` (JSON-RPC preferred, HTTP+JSON fallback, v0.3 peers via
  the compat layer). Streaming peers → `sendMessageStream`; others → blocking `sendMessage` and
  `getTask` polling with backoff until a terminal / `input-required` / `auth-required` state
  (timeout 30 min). Abort → `cancelTask` at the peer. Each turn is an `a2a_remote_tasks` row and
  emits `a2a.task.updated` to the acting user; agent changes emit `a2a.remote_agent.changed` to the org.
  Only the person who sent a task reads its text, answer, artifacts, error and remote ids; an admin gets
  the state, times and where it came from (`task-access.ts`, D160).
- Service `a2a` (`A2AService` in contracts) + extras in `A2AServiceImpl` (`service.ts`):
  `agentTools(orgId)` (tools `list_remote_agents`, `delegate_to_remote_agent`), `mentionables(orgId)`,
  `listExposures`, `setExposure`, `previewCard`.
- Chat: this module listens to `chat.message.created`; a user message with a plain `@<slug>` of an
  enabled remote agent (and no Hive5 agent with that slug) is sent as that user; the reply is posted
  in the thread as a system message (`metadata.a2a`). Follow-ups in the thread continue the remote
  `contextId` and answer `input-required` tasks.

## REST (`/api/a2a`)

`GET /exposures`, `PUT /exposures/:agentId` (admin), `GET /exposures/:agentId/card`;
`GET|POST /remote-agents` (POST admin), `GET|PATCH|DELETE /remote-agents/:id` (PATCH/DELETE admin),
`POST /remote-agents/:id/refresh`, `POST /remote-agents/:id/test {text?}`,
`POST /remote-agents/:id/messages {text, contextId?, taskId?}`, `GET /remote-agents/:id/tasks[?all=1]`,
`GET /mentionables`, `GET /tasks/:id`, `POST /tasks/:id/cancel`.

## Module switch (D86, PLQ-640)

An optional module. While an admin has it off in the org: `/api/a2a` answers 404 `module_off`;
the public `/a2a/<orgSlug>/...` cards and JSON-RPC endpoints answer the same 404 as an unknown agent
(a caller does not learn the module is off); runs get no `list_remote_agents` /
`delegate_to_remote_agent` (tools handed out earlier refuse); `send` (workflow A2A steps) throws 404
`module_off`; `mentionables` is empty and chat `@slug` does nothing. Published exposures and remote
agents are kept; turning it on restores them.

## Gaps (need changes outside this module)

- **contracts**: `ExposedAgentView`/`AdvertisedSkill` (mirrored in the web module),
  `A2AService.agentTools(orgId)` and `mentionables(orgId)`.
- **agents**: include `ctx.services.optional('a2a')?.agentTools(orgId)` in the run's tool set;
  show remote agents in the agents list (provider `a2a`); `agent.a2a` exposure on agent details
  (currently in Settings → Integrations → A2A agents).
- **workflows**: agent node config `remoteAgentId` (or `remoteAgent: <slug>`) → call
  `ctx.services.a2a.send({ remoteAgentId, actingUserId: <run starter>, text: <rendered instruction>,
  context: { workflowRunId, workflowNodeId }, signal })`; map `completed` → step output
  (`task.output`), `input-required` → `needs_review`/blocked, other terminal states → failed.
- **chat (web)**: offer `GET /api/a2a/mentionables` in the composer's `@` autocomplete and render
  `metadata.a2a` replies with the remote agent's name/avatar.
- **core**: add `/a2a/` to `NON_SPA_PREFIXES` (app.ts) and to the Vite dev proxy.
