# plugins/codex

Provider plugin **Codex** (PLQ-427, D29): agents on the user's ChatGPT/OpenAI account through
`codex app-server` (JSON-RPC over stdio, the protocol of the Codex IDE extensions).

- **Login** — `account/login/start {type: chatgptDeviceCode}`: Hive5 shows the verification page
  and the one-time code, the user signs in and types it, Codex stores the login in the user's
  `CODEX_HOME` (`ProviderUserContext.configDir`, `cli_auth_credentials_store="file"`). Hive5 never
  signs in on the user's behalf.
- **Status / limits** — `account/read`, `account/rateLimits/read` (cached 60 s / 4 min). Windows are
  matched by length (300 min → `five_hour`, 10080 min → `seven_day`); a window Codex does not report
  stays `usedPercent: null` ("unknown" in the UI).
- **Sessions** — one `codex app-server` per session (`session.ts`), `thread/start | thread/resume`,
  `turn/start`, `turn/interrupt`. Events are mapped in `events.ts` (same table as hive5-core's
  `agent/codex_events.rs`, docs/HIVE5-CORE.md §6.7). Hive5 tools are Codex dynamic tools (namespace
  `hive`, experimental API); command / file-change / MCP approvals go to `requestApproval` (Hive5
  approval cards) and are answered `accept` / `decline` only.
- **Environment** — allowlisted variables only (`cli.ts`), `CODEX_HOME` of the user, OpenAI key
  overrides stripped. `HIVE_CODEX_BIN` overrides the binary.

Server runs use this plugin only when the hive5-core daemon does not announce the `codex` feature;
otherwise the daemon runs the session (login, status and limits always come from here).

Tests: `plugins/codex/test` with a scripted fake app-server (`fake-codex.mjs`, configured through
`<CODEX_HOME>/fake-env.json` because the plugin passes a clean environment).

**1.2.0 (PLQ-474)**: all texts for people and agents (settings, tool descriptions, errors, prompts, model labels, changelog) are in English; behaviour is unchanged. Older versions stay as published.
