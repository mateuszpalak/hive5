# Web module: `automations`

**Owner:** the `automations` module agent. `module.tsx` (currently a stub) default-exports
`defineWebModule({ id: 'automations', routes, navItems, sidebarSections, settingsPanels, Provider, Background })`
and is auto-registered by `import.meta.glob('./modules/*/module.tsx')`.

- UI kit: `@/ui` (Button, Input, Dialog, Menu, Avatar, Badge, StatusDot, Tabs, Markdown, EmptyState, toast …).
- Shell API: `@/shell` (`useSession`, `api`, `useWsEvent`, `useWsTopic`, `usePresence`, `useTyping`,
  `SidebarHeading/SidebarItem`, `platform`, `ComingSoon`).
- Native features ONLY via `platform` (`openExternal`, `notify`, `setBadge` …) — never import `@tauri-apps/*`.
- Query keys start with `['automations', …]`. UI copy follows the language rule in `AGENTS.md` §2. Must work at phone width.
- Scope & server contract: `apps/server/src/modules/automations/README.md`.

v3: run history shows why a run started and whether it acted with the owner's authority (`provenance.ts`).
