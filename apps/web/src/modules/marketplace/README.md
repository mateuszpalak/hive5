# Web module: `marketplace`

**Owner:** the `marketplace` module agent. `module.tsx` (currently a stub) default-exports
`defineWebModule({ id: 'marketplace', routes, navItems, sidebarSections, settingsPanels, Provider, Background })`
and is auto-registered by `import.meta.glob('./modules/*/module.tsx')`.

- UI kit: `@/ui` (Button, Input, Dialog, Menu, Avatar, Badge, StatusDot, Tabs, Markdown, EmptyState, toast …).
- Shell API: `@/shell` (`useSession`, `api`, `useWsEvent`, `useWsTopic`, `usePresence`, `useTyping`,
  `SidebarHeading/SidebarItem`, `platform`, `ComingSoon`).
- Native features ONLY via `platform` (`openExternal`, `notify`, `setBadge` …) — never import `@tauri-apps/*`.
- Query keys start with `['marketplace', …]`. Polish UI text. Must work at phone width.
- Scope & server contract: `apps/server/src/modules/marketplace/README.md`.
