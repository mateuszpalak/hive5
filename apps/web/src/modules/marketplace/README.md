# Web module: `marketplace`

**Owner:** the `marketplace` module agent. `module.tsx` (currently a stub) default-exports
`defineWebModule({ id: 'marketplace', routes, navItems, settingsPanels, Provider, Background })`
and is auto-registered by `import.meta.glob('./modules/*/module.tsx')`.

- UI kit: `@/ui` (Button, Input, Dialog, Menu, Avatar, Badge, StatusDot, Tabs, Markdown, EmptyState, toast …).
- Shell API: `@/shell` (`useSession`, `api`, `useWsEvent`, `useWsTopic`, `usePresence`, `useTyping`,
  `SidebarHeading/SidebarItem`, `platform`, `ComingSoon`).
- Native features ONLY via `platform` (`openExternal`, `notify`, `setBadge` …), never import `@tauri-apps/*`.
- Query keys start with `['marketplace', …]`. UI copy follows the language rule in `AGENTS.md` §2. Must work at phone width.
- Scope & server contract: `apps/server/src/modules/marketplace/README.md`.

## Implementation

- Routes: `/marketplace?tab=all|agent|skill|app|workflow|automation|guideline|provider|installed|mine&q=…`,
  `/marketplace/item/$kind/$slug` (detail: description, dependencies, changes, files, settings of providers and automations),
  `/marketplace/create/$kind` and `/marketplace/edit/$id` (markdown editors for skill / guideline,
  "Publish to the organization marketplace").
- Nav badge = number of available updates (every member, D74). Members install and update; the
  installer or an admin turns an installation off or uninstalls it (`permissions.ts`, D74). An app's item page keeps install, uninstall,
  on/off and the version; its settings (admins only, the page tells a member so) (secrets write-only, webhook URL, test connection, project
  mapping) live only in Settings → "Integrations" (automations module), and the item page links there
  instead of a "Settings" tab (PLQ-599, PLQ-596 d1). Providers and automations keep the "Settings" tab. `MarketplaceRealtime` invalidates queries on
  `marketplace.*` WS events.
- Files: `api.ts` (TanStack Query hooks, keys `['marketplace', orgId, …]`), `lib.ts` (labels, helpers),
  `MarketplacePage.tsx`, `ItemPage.tsx`, `ContentView.tsx` (SKILL.md / AGENT.md / workflow / automation
  renderers), `InstallDialog.tsx` (dependency plan), `SettingsForm.tsx`, `OrgItemEditor.tsx`.
  Tests: `marketplace.test.tsx`.

## Channel templates (PLAN §15.1 p.10)

- The `channel-template` kind in the marketplace tabs ("Channel templates"), the template description
  (`ChannelTemplateSummary` + a preview of the starter document), a "Create channel" button on the page of an
  installed template, an editor for custom templates (`/marketplace/create/channel-template`).
- "New channel from template": `templates/NewChannelFromTemplate.tsx`: pick a template → variable fields
  → preview of the name, topic and document (rendered by the server) → create the channel. The page
  `/channels/new?template=<slug>`, the dialog `NewChannelFromTemplateDialog` and the button
  `NewChannelFromTemplateButton`.
- `templates/ChannelPins.tsx`: pinned workflows and automations in the channel header (live through
  `marketplace.channel.pins.changed`).
- `index.ts` exports the components for the chat module.
- Item icons (D113 point 6): an org item stores a stroke-icon key from `item-icons.ts` (picked in
  `IconPicker.tsx`); a stored emoji is ignored and the kind's icon is drawn instead, with no data migration.
