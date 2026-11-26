# Server module: `chat`

**Owner:** the `chat` module agent. Work only inside `apps/server/src/modules/chat/` (and
`apps/web/src/modules/chat/` for the UI). Shared files (core, contracts, plugin-sdk, shell) are
read-only for module agents — see `docs/ARCHITECTURE.md`.

## Scope
Czat jak Slack (PLAN §3): kanały publiczne/prywatne, DM 1:1 i grupowe, wątki, reakcje, @wzmianki osób i agentów, edycja/usuwanie, nieprzeczytane, wyszukiwanie full-text (`to_tsvector('hive', …)`), wskaźnik pisania. Wzmianka `@agent` / DM do agenta → `services.agents.runAgent` i streaming odpowiedzi. Akcje „Utwórz zadanie z rozmowy” (`services.tasks.createTask` z transkryptem) i „Zapisz do wiedzy” (`services.knowledge.write`).

## Contract
- Entry: `index.ts` exporting `register(ctx: ModuleContext)` (types from `../../sdk.ts`).
  The module is skipped until `index.ts` exists.
- Routes: `ctx.app` is mounted at **`/api/chat`**.
- Migrations: `migrations/NNN_chat_<opis>.sql`, numbers **100-199**.
- Services: provides `chat` (ChatService); registers bus audience resolver `channel` (members → user ids) and topic authorizer `channel` (`channel:<id>`) — interfaces in `packages/contracts/src/services.ts`.
- Events: `chat.*` from `HiveEventMap` (`packages/contracts/src/events.ts`); add new ones with
  `declare module '@hive/contracts'` inside this module.
- Web: /chat, sidebar: Kanały (10), Wiadomości (20); nav Czat (10); unread badge via `platform.setBadge`.
- Tests: `*.test.ts` next to the code, using `createTestApp({ modules: ['chat'] })` from
  `apps/server/test/helpers.ts`.
