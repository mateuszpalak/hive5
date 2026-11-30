# Web module: `agents`

**Owner:** the `agents` module agent. `module.tsx` (currently a stub) default-exports
`defineWebModule({ id: 'agents', routes, navItems, sidebarSections, settingsPanels, Provider, Background })`
and is auto-registered by `import.meta.glob('./modules/*/module.tsx')`.

- UI kit: `@/ui` (Button, Input, Dialog, Menu, Avatar, Badge, StatusDot, Tabs, Markdown, EmptyState, toast …).
- Shell API: `@/shell` (`useSession`, `api`, `useWsEvent`, `useWsTopic`, `usePresence`, `useTyping`,
  `SidebarHeading/SidebarItem`, `platform`, `ComingSoon`).
- Native features ONLY via `platform` (`openExternal`, `notify`, `setBadge` …) — never import `@tauri-apps/*`.
- Query keys start with `['agents', …]`. UI copy follows the language rule in `AGENTS.md` §2. Must work at phone width.
- Scope & server contract: `apps/server/src/modules/agents/README.md`.

v3 (PLAN §15.1): agent form section "Safeguards" (who can call me + allowlist, guard hooks),
agent page: "Turn off / Turn on" (`!off` / `!on`), card "Usage and cost" (per day, per run; owner and
admins), run page: "Work log" (readable activity rows, live `agent.activity.row`, folded reads /
searches, failures highlighted) with the "Raw log" tab (previous transcript), per-turn usage,
provenance ("Started by") and the owner-only capabilities the run did not get.
