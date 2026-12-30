# Web module: `automations`

**Owner:** the `automations` module agent. `module.tsx` (currently a stub) default-exports
`defineWebModule({ id: 'automations', routes, navItems, settingsSections, Provider, Background })`
and is auto-registered by `import.meta.glob('./modules/*/module.tsx')`.

- UI kit: `@/ui` (Button, Input, Dialog, Menu, Avatar, Badge, StatusDot, Tabs, Markdown, EmptyState, toast …).
- Shell API: `@/shell` (`useSession`, `api`, `useWsEvent`, `useWsTopic`, `usePresence`, `useTyping`,
  `SidebarHeading/SidebarItem`, `platform`).
- Native features ONLY via `platform` (`openExternal`, `notify`, `setBadge` …), never import `@tauri-apps/*`.
- Query keys start with `['automations', …]`. UI copy follows the language rule in `AGENTS.md` §2. Must work at phone width.
- Scope & server contract: `apps/server/src/modules/automations/README.md`.

v3: run history shows why a run started and whether it acted with the owner's authority (`provenance.ts`).

Design v2 (PLQ-702, D113): the list (`AutomationsPage`, `AutomationList`) is a table of rows (switch, name with the
mono "trigger → actions" line, on behalf of, next run, last run as a dot and a word); its columns follow the list's
width (container queries). `?selected=<id>` opens the inspector (`AutomationInspector`: who pays, the trigger,
condition and action chain, the five latest runs, Run now / Edit / Open); from 1280 px it sits beside the list,
below that it is a drawer, and it stays closed until a row is selected. The section panel lists All / On / Failing
with counts (`useAutomationsViews`, current project plus unscoped), the automations only on an automation's page, and
the templates (`TemplatesBlock`), folded into one row once the project has an automation.

Design v2, detail and form (PLQ-710, D113): the automation page has Run now beside the name and Edit, Turn off / Turn
on, Publish and Delete in the "…" menu of the top bar (D218), the status chips and the run history (a dot, the status word with ×N, the source and summary, mono time;
a row opens the steps, cause and trigger data) on the content plane and the definition in a 360 px inspector from
1024 px (above the history below that). For webhook, polling and event triggers the definition and the form say in one
line that such a start never gets the owner's authority (D9, D5).

Editor (PLQ-952, D211): a new automation opens in a dialog (`openNewAutomation()` in `new-automation.ts`, shown by
`NewAutomationHost.tsx`, D217); `/automations/new` (also with `?template=`) goes to the list and opens it. The steps When,
What, Check are in `editor/use-automation-wizard.tsx`. `AutomationEditor.tsx` chooses for Edit: a marketplace automation
that still needs setup, is off and has never run gets the same steps on a page (`editor/SetupWizard.tsx`). Any other Edit opens `editor/AutomationForm.tsx`: one page, two columns from 1280 px. Both use
`editor/use-draft.ts` (one draft, so a step never loses input) and the same parts; `editor/steps.ts` maps each
validation error to its step, suggests the name and lists what the closed "Advanced" row names. Saving fills in
`configMissing` on the server: a setting that got a value leaves the list, the rest stay named (PLQ-953).

Connecting GitHub or Sentry (PLQ-949, D213): `connect/IntegrationWizard.tsx` (Token, Test, Projects, Events, Done), opened by
`useIntegrationWizard` from a "Not set up" row, a "Connect" button for an app that is not installed, and the form
(`IntegrationView`). `connect/services.ts` holds what differs between the two (keys, permissions, links); its permission
lists follow the calls in `plugins/<slug>` and `integrations-<slug>`, so change both together. `connect/use-connect.ts`
keeps the draft and saves per step.
