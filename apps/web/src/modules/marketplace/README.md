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

## Implementation

- Routes: `/marketplace?tab=all|agent|skill|app|workflow|automation|guideline|provider|installed|mine&q=…`,
  `/marketplace/item/$kind/$slug` (detail: opis, zależności, zmiany, pliki, ustawienia aplikacji),
  `/marketplace/create/$kind` and `/marketplace/edit/$id` (markdown editors for skill / guideline,
  „Publikuj do marketplace organizacji”).
- Nav badge = number of available updates (admins). App settings (secrets write-only, webhook URL, test
  connection) are on the item page (tab „Ustawienia”); the Settings → „Integracje” panel belongs to the
  automations module (it reads/writes the same marketplace installation settings). `MarketplaceRealtime` invalidates queries on
  `marketplace.*` WS events.
- Files: `api.ts` (TanStack Query hooks, keys `['marketplace', orgId, …]`), `lib.ts` (labels, helpers),
  `MarketplacePage.tsx`, `ItemPage.tsx`, `ContentView.tsx` (SKILL.md / AGENT.md / workflow / automation
  renderers), `InstallDialog.tsx` (dependency plan), `SettingsForm.tsx`, `OrgItemEditor.tsx`.
  Tests: `marketplace.test.tsx`.

## Szablony kanałów (PLAN §15.1 p.10)

- Rodzaj `channel-template` w zakładkach marketplace („Szablony kanałów”), opis szablonu
  (`ChannelTemplateSummary` + podgląd dokumentu startowego), przycisk „Utwórz kanał” na stronie
  zainstalowanego szablonu, edytor własnych szablonów (`/marketplace/create/channel-template`).
- „Nowy kanał z szablonu”: `templates/NewChannelFromTemplate.tsx` — wybór szablonu → pola zmiennych
  → podgląd nazwy, tematu i dokumentu (renderowane przez serwer) → utworzenie kanału. Strona
  `/channels/new?template=<slug>`, okno `NewChannelFromTemplateDialog` i przycisk
  `NewChannelFromTemplateButton`.
- `templates/ChannelPins.tsx` — przypięte workflow i automatyzacje w nagłówku kanału (na żywo przez
  `marketplace.channel.pins.changed`).
- Komponenty dla modułu czatu eksportuje `index.ts`.
