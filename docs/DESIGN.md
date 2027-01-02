# Hive5 design rules

Short, enforceable rules for the shared design layer (`apps/web/src/styles.css`, `apps/web/src/ui/*`).
Since D113 the app follows the **Hive5 v2 design system**: a quiet, dense working tool. Near-black or
white planes, hairlines, Inter and JetBrains Mono, with honey and bees as the only warmth. Dark is the
primary theme; light has the same structure, and every token has both values.

Principles (from the design system):

1. **People decide, agents do the work.** Anything that waits for a person looks the same everywhere:
   the waiting chip (`waiting` / `on-waiting`).
2. **Who pays is shown when it is somebody else**, and always before something starts and in a decision (D9, D231). Limits are meters.
3. **State is a word.** A chip with a dot or an icon and a word, never a coloured card or row.
4. **Honey is the brand, not a state.** It marks the primary action, focus, unread dots, the logo and
   a selected card. It never fills a chat bubble or signals an error.
5. **Quiet by default.** Hairlines over boxes, no resting shadows (except the felt honey primary button, D232), one primary button per surface.

## Tokens

All tokens live in `@theme` (light values) and `.dark` (dark values) in `styles.css`; Tailwind
utilities read them (`bg-panel`, `text-muted`, `border-line-strong`, `shadow-float`).

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| `bg` | #0b0b0c | #ffffff | content plane: pages, lists, chat, cards |
| `panel` | #111113 | #fafaf9 | menu, inspectors, composer, fields |
| `raised` | #1c1c1f | #eeeeec | avatars of people, meter tracks, icon tiles, skeletons, toggle off |
| `ink` | #ededef | #18181b | primary text and icons; the neutral button fill |
| `muted` | #8e8e96 | #62626a | secondary text, inactive nav (4.5:1 on `bg` and `panel`) |
| `subtle` | #808088 | #707078 | tertiary text: timestamps, section labels, kbd hints; never body copy |
| `line` | white 7 % | black 7 % | hairlines between rows, around cards and panels |
| `line-strong` | white 12 % | black 12 % | control borders, secondary buttons, cards, composer edge |
| `selected` | white 6 % | black 5 % | selected row, active tab pill, hover |
| `honey` / `on-honey` | #f5a524 / #18120a | same | brand: primary fill, logo, focus, unread dot, toggle on |
| `honey-tint` | honey 14 % | honey 14 % | the agent avatar tile, quiet honey counters |
| `waiting` / `on-waiting` | honey 14 % / #f5b54a | #fdf1dc / #8a4b06 | **only** "waiting for you" |
| `working` | #5b8def | #2f6fdb | status dot: in progress |
| `done` | #3fb37f | #15803d | status dot and check: done, passing, online |
| `review` | #9b7bff | #6d3fd6 | status dot: in review |
| `danger` | #e5534b | #c93c34 | blocker, failed run, destructive confirmation, error text |
| `idle` | #696970 | #a8a8b0 | status dot only: idle, offline, off |
| `diff-add` / `diff-del` | green / red 10 % | 12 % / 10 % | diff and suggestion line grounds |
| `island` | #18181b | #ffffff | Notice Island and toast surface |
| `scrim` | black 55 % | ink 35 % | behind dialogs and sheets |

Shadows: `shadow-float` (Notice Island, toasts, menus, palette), `shadow-dialog` (dialogs, sheets),
`shadow-ring-honey` (focus halo, a selected card). Resting surfaces have none.

**Older token names still work** and are aliases of the v2 values, so existing markup keeps rendering:
`surface` = `bg`, `surface-2` = `panel`, `surface-3` = `raised`, `fg` = `ink`, `border` and
`border-faint` = `line`, `border-strong` = `line-strong`, `hover` = `selected`, `sidebar` = `panel`
(`sidebar-fg` = `muted`, `sidebar-muted` = `subtle`, `sidebar-ink` = `ink`, `sidebar-hover` /
`sidebar-active` = `selected`), `accent` / `ring` = `honey`, `accent-fg` = `on-honey`, `accent-hover`
and `link` = `on-waiting` (honey ink that reads on both themes), `accent-soft` = `honey-tint`,
`waiting-soft` / `waiting-ink` = `waiting` / `on-waiting`, `status-working` / `status-review` /
`status-done` / `status-idle` = the status colours, `status-blocked` = `honey` (the waiting dot),
`success` = `done`, `success-soft` = `diff-add`, `danger-soft` = `diff-del`, `info` = `working`,
`warning` = `ink` (a caution is a neutral chip with an icon, D15), `overlay` = `scrim`,
`shadow-lifted` = `shadow-float`, `shadow-pop` = `shadow-dialog`. New code uses the v2 names.

## Type

- **The system font on Apple devices** (`-apple-system`, San Francisco) and **Inter** everywhere else (D236), **JetBrains Mono** for code, commands, paths, IDs, limits, counters and
  timestamps. Inter and JetBrains Mono are bundled from npm (`@fontsource-variable/inter`,
  `@fontsource-variable/jetbrains-mono`, OFL-1.1, licence texts in `apps/web/public/fonts/`); nothing
  loads from a font CDN at runtime. `font-display` is the same face with title tracking (brand
  moments keep their size, not a different face).
- The scale (D224; set in `styles.css`, so the Tailwind classes already use it):

  | Class | Size / line | v2 style | Use |
  | --- | --- | --- | --- |
  | `text-2xs` | 11 / 14 | | tiny counters |
  | `text-xs` | 12 / 16 | `label` | chip text, panel section labels (sentence case) |
  | `text-small` | 13 / 19 | `small` | meta lines and descriptions under a row title, button labels |
  | `text-sm` | 14 / 21 | `ui` | **interface text** (the page default): rows, fields |
  | `text-base` | 15 / 24 | `chat` | chat messages and document body |
  | `text-lg` | 18 / 26 | `title-sm` | drawer, inspector and dialog titles |
  | `text-xl` | 20 / 28 | `title` | page and run titles |
  | `text-2xl` | 24 / 32 | `title-lg` | Home greeting, agent name, marketplace heading |
  | `text-3xl` | 30 / 38 | `title-xl` | brand moments only: first run, onboarding, sign-in |

- Titles are 600 with negative tracking (built into the scale). Weights: 400 body, 500 labels and
  buttons, 600 headings. `tabular-nums` (or mono) wherever numbers tick.
- Copy: sentence case everywhere, verbs on buttons, "…" when a dialog follows, no exclamation marks.
  Polish runs 20-30 % longer, so no layout relies on an exact text width.

## Planes, strokes and radii

- **Planes:** `bg` for content, `panel` for the menu, inspectors and the composer, `raised`
  for tiles, tracks and avatars. Separation is the `line` (7 %) and `line-strong` (12 %) hairlines,
  never a shadow.
- **Hover and selection** are the `selected` overlay. A clickable card answers with a stronger stroke
  and the overlay; it does not lift.
- **Radii:** `rounded-xs` 5 (chips, kbd, tags), `rounded-sm` 8 (buttons, inputs, nav rows),
  `rounded-md` 10 (logo tile, task cards, small fields), `rounded-lg` 12 (cards in chat and panels),
  `rounded-xl` 14 (composer, large cards, empty-state boxes), `rounded-2xl` 16 (dialogs, the floating
  chat window), `rounded-full` (Notice Island, toggles, dots, pills).
- **Spacing** steps are 4 / 6 / 8 / 12 / 16 / 20 / 28 / 40 px (Tailwind `1`, `1.5`, `2`, `3`, `4`,
  `5`, `7`, `10`).
- **The honey glow is a brand moment**, not a page background: sign-in, first run and onboarding sit
  on flat `bg` with a soft honey glow from the top (`BrandGlow`), and the sign-in brand panel adds a
  faint dot grid (`BrandPanelBackdrop`, both in `app/brand`). Ordinary app pages are flat `bg`. The
  `bg-honeycomb` utility is removed; the honeycomb remains only as a chat wallpaper.

## Shell (D113)

The frame every module plugs into (`app/Shell.tsx`, the parts in `app/shell/`; sizes are tokens:
`w-sidebar`, `h-topbar`, `h-statusbar`):

- **One menu** 244 px on `panel` (`shell/Sidebar.tsx`, D236; no line beside it). From the top: the app and the
  project switcher with the conversation filter beside it, a warning when the connection is lost or a Claude limit is more than 80 % used
  (`MenuWarnings.tsx`), then the scrolling part (`MainMenu.tsx`): the sections as rows (Home, Tasks, Review,
  Workflows, Automations), **More** (Knowledge, Files; folded, remembered per person on the device, always open on one of its sections), and two
  headed groups: Agents (the pinned ones and "All agents") and Chat (unread, channels, messages, People,
  Reminders). A module says where its section goes with `NavItem.menuPlacement`. The current section is on
  `selected` with `aria-current="page"`; a count (`useBadge`, up to 99+) is amber only for what waits for a
  person, and the label says what it counts (`NavItem.badgeLabel`, D177). ↑/↓, Home and End move between the rows.
- **Lists in the menu** are module blocks (`sidebarSections` with `nav`): `show: 'always'` on every page,
  `show: 'detail'` only on the detail pages of the section (a workflow run lists the recent runs, an
  automation lists the automations). Every row is one line. A 24 px "+" beside a group (`NavItem.panelAction`)
  shows on hover and focus.
- **The bottom of the menu** holds the limits and the load of the computer as rows with small meters
  (`StatusBar variant="menu"`; the connection only while something is wrong), on Home also the logos of the
  apps that can be connected (`HomeApps`, D233), then the account avatar (`UserMenu`), Marketplace, Help
  (Support, What's new, Keyboard shortcuts, First steps), Settings and the Inbox bell (`MenuFoot.tsx`).
- **Collapsed** with ⌘\ / Ctrl+\ or the button at the left of the top bar (remembered per person on this device),
  the menu is gone; then the top bar also shows the bell, and the status bar shows at the bottom.
- **In the Mac app** the menu lets the window's own blur through (`.menu-surface`, only with
  `data-platform='macos'` and without `prefers-reduced-transparency`); everywhere else it is flat `panel`.
  The panel colour covers 40 % there, and `muted` and `subtle` are stronger inside the menu, so text reads on any wallpaper.
- **Top bar** 48 px (`shell/TopBar.tsx`): the collapse button, a breadcrumb (visible on detail pages and
  when the menu is collapsed, otherwise screen-reader text, D174; section / view; a detail
  page names its item instead of the view with `useBreadcrumbTail`, e.g. Agents / Code Reviewer), the
  `center` slot (conversation tabs), the `shell.topbar.before-search` slot (the open live preview
  button, D199; the search and the bell keep their place when it appears), the `actions` slot right before it (the "…" menu
  of the screen, D216), the search field "Search or jump to…" (opens the command palette; an icon below `lg`) and, only
  while the menu is collapsed, the `shell.topbar.end` slot (the Inbox bell; in the menu it gets `variant: 'menu'`). No line under it. The Notice Island hangs under it.
- **Inspector** 280-400 px on `panel`, where a screen draws one (the task drawer): details of the
  selected item (D113, in part superseding D61).
- **Status bar** 32 px, desktop only and only while the menu is collapsed (D236), 13 px `muted` on `panel` with a hairline above (D223): limits and
  device load as one small meter each (the fullest value, or every value with a warning, D231), the decisions waiting for you
  (`on-waiting`; the same number as "Waiting for you" on Home, D177; when there are none, the agents working, if any), and at
  the right connection and sync. The other values, the battery, the other machines and the devices online are in the tooltips.
  Limits and load have a card with bars instead of a text tooltip (PLQ-983).
  Agents at work, automatic decisions today, the response time and versions are in the tooltips. A warning colours its number and meter.
  Every number names what it counts. Right-click
  chooses the items (Settings → App).
- Planes are separated by `line` hairlines only.
- **Phone** (below `md`): a 52 px top bar (menu, section name, the open live preview
  button, search, Inbox bell, new message), the bottom navigation with the first four sections and More (`shell/BottomNav.tsx`). The menu opens
  as a drawer, with the limits as full meters. More is a sheet: my profile row (role and organization),
  a grid of the other sections, Marketplace, Help's pages and Settings, and the limit meters.
- **Settings** replace the sections in the same menu with their groups and panels and a "Back" to the page
  they were opened from (`SettingsMenu.tsx`, D236). They also open with ⌘, / Ctrl+, and, in the Mac app, from the
  application menu; a phone picks a panel from the overview instead (D212). The scope chip ("Only you", "Whole
  organization") stays, and the command palette has an entry per section. A panel that only an admin can open shows a
  quiet "admin" after its name (`NavView.note`), and the breadcrumb reads Settings / panel (only with the panel collapsed). The groups fold: Your account, Agents
  and Team are open by default, the current panel's group is always open, and the choice is remembered
  per person on the device (D174).
- The views of a section (`NavItem.useViews`) are the page's own `NavTabs` at every width, not rows of the menu
  (D236), except in Settings. On a computer the tabs have no frames and no icons, and their counts are plain grey numbers.
- The small Guide chat window (desktop companion, `windowRole === 'guide-chat'`) has its own frame:
  a 48 px header with the Guide's bee and "Only this conversation", then the conversation.

## Sidebar lists and counters

- Section labels in the menu are sentence case, 12 px medium (`text-xs`), `text-subtle`, never
  uppercase.
- Nav rows: 32 px minimum (touch: 44), `rounded-sm`, `text-muted`; hover and the current row on
  `selected`, the current row's text `ink`.
- **Counters** are quiet (`<CountBadge tone="quiet">`, honey tint, mono). Solid honey only where
  something is addressed to me (@mentions, unread dot). Counts of things waiting for me use the
  waiting chip.
- **Agents** (D226): my sessions under "Waiting for a person", "Working", "Stuck" and "Finished today" (the
  title of the work, then agent, state and place), then Devices with the sessions of other tools.
- The D71 pinned-agent tile grid is superseded by D113: pinned (or recent) agents are rows with the
  20 px agent avatar, the name and the state word ("waiting" in `on-waiting`, "working").

## Page header

Every section screen starts with `<PageHeader>` from `@/ui` (Dashboard, Agents, Workflows,
Automations, Knowledge, Files, Marketplace, Support, Settings, Team, People, Reminders, and detail
pages that use it). Screens with a header of their own (the Tasks board with its board switcher, the
agent page with its live avatar) follow the same rules:

- **A title and one short sentence under it** (D227): the title is 20 px on phones, 24 px from `sm`
  (`text-xl sm:text-2xl`), semibold Inter, the same on every screen; the description is one muted
  14 px sentence in plain words, at most two lines. No icon tile next
  to the title: the sidebar already shows the section's icon. A detail page may put a back link
  before the title (`back`), never a decorative icon. The agent page keeps its live avatar (a mascot
  moment).
- **The screen's main action on the right** (`actions`): the honey primary `Button` (default size),
  plus at most a secondary (D61). The screen's "…" menu is `<PageMenu>` from `@/shell`: in the top bar, left of the
  search, and next to the content on a phone (D216). On a phone the actions wrap under the title.
- **Flat, on the content plane**: no band, no surface fill, no bottom border. 16 px top padding on
  phones, 24 px from `sm`; 12 / 16 px down to the tabs.
- **One left edge**: the header, `NavTabs`, `SectionToolbar` and the content share one max width
  (`width`: `narrow` 3xl, `medium` 5xl, `wide` 6xl by default, `full`; `PAGE_WIDTH` in
  `ui/page-width.ts`), with the side padding inside it (`mx-auto max-w-* px-4 sm:px-6`, like the
  content's `mx-auto max-w-* p-4 sm:p-6`). So the title, the first tab, the search field and the list
  start at the same x.
- **One width per section** (D69): the header and the tab row have the same width on every tab of a
  section, the section's widest (Agents, Workflows, Automations, Tasks, Knowledge, Files and Team `wide`, Settings and Support `narrow`; D78), so
  the title never jumps when you switch tabs. A tab whose content is narrower (Agents → What Hive5
  decided, Knowledge → My memory) keeps the section's frame and **left-aligns** its narrower column
  in it: `<div className={cn('mx-auto w-full p-4 sm:p-6', PAGE_WIDTH[section])}><div
  className="max-w-3xl">…`. Never centre a narrower column under a wider header.
- **Tabs** (`NavTabs`, D59) sit flush under the header as a row of **pills** (D69, see "Tabs and
  filters are pills"): the first pill starts at the title's edge, no hairline under the row, a quiet
  counter inside the pill (`CountBadge tone="quiet"`, e.g. the Inbox badge, D62). On a phone a row
  wider than the screen scrolls sideways with a fade and a chevron at the clipped edge; from `sm` up
  the pills wrap, nothing scrolls sideways.

## Agents and people (AgentAvatar)

- **Agents are plush felt bees on a rounded tile** (`<Avatar kind="agent">`, D122): the catalog agent's
  own art (`public/mascots/<slug>.webp`), else the plain bee without props (`default.webp`, D121), at
  every size, with two felt wings drawn behind the art.
- **Each agent has its own tile colour** (D241): one of six muted hues from its slug (`agentHue`), never
  honey, amber or yellow. Pass `slug` to `Avatar` wherever it is known. Uploads, Hive5 itself (`brand`)
  and an unnamed agent keep the plain tile. Lists pass `still`, so the wings do not move.
- **A menu row ends with at most one thing** (D241): a "waiting" chip, else the unread count, else a grey
  "working", "new" or the time of the last message. In the translucent dark menu of the Mac app the chip is opaque.
- **People are round initials** on `raised` (or their photo, round). Shape tells them apart at a
  glance: square tile = agent, circle = person.
- Sizes: `xs` 20 (radius 6), `sm` 26 (7), `lg` 40 (10), `xl` 64 (16) are the design sizes; `md` 32
  (8) is the dense-row size between them, `tile` is 64. A status dot sits on the lower-right corner
  with a 2 px ring in the ground colour.
- **An agent's own avatar keeps working:** an uploaded image is drawn on the same tile instead of the
  bee.
- **No emoji in the UI** (D113): an agent's avatar is the plush bee or an uploaded image, a
  Marketplace item's icon comes from a stroke-icon picker, a person's status is text only. Stored
  emoji and `bee:<n>` hue values are ignored by the UI (no data migration, D122). An uploaded image is
  a 96 px PNG, JPEG or WebP data URL (the agent form's `AvatarPicker`, at most 16 000 characters,
  checked by the server).
- **Plush scenes** (`PlushArt`) stay for sign-in, first run, onboarding, the desktop pet
  and the swarm on the splash after an update (D114, D221); ordinary empty states use the icon tile. Marketplace kind tabs show a felt
  banner (`public/marketplace/kind-*.webp`).
- Only the avatar **in focus** moves (see "The living mascot"); avatars in lists are still.

## State lives in a chip, never in the card

- Cards, rows, tiles and panels are **neutral surfaces** (`bg` / `panel`, `line` / `line-strong`).
  No state-tinted backgrounds and no state-coloured borders on a card. A selected card (onboarding, a
  choice) may take a honey edge with `shadow-ring-honey`.
- A state is a **chip with a dot or an icon and a word**: `<Badge tone="…">` from `ui/Badge.tsx`.
  20 px high, `rounded-xs`, 12 px medium text.
  - **Status chip** (`success`, `danger`, `info`, `warning`, `working`, `review`, `idle`): a
    `line-strong` outline, `ink` text and a 6 px dot or a 12 px icon in the status colour (a check for
    done, ! for an error, a caution icon for a warning, a dot for working, review and idle).
  - **Waiting chip** (`tone="waiting"`): `waiting` ground, `on-waiting` text, a hand icon. **Amber
    means one thing: something waits for a person** (a decision, permission, question, gate or
    hand-off request) and the counters of such items. Everything else that needs attention is
    `tone="warning"`.
  - **Tag chip** (`tone="tag"`, also `neutral`): a `line` outline and `muted` text, for scope (Only
    you, Whole organization), labels and flags.
- Never a chip inside a chip; never honey for a status.
- Alerts that stop work (an error banner, a failed request) may use the `diff-del` ground; that is a
  message, not a card.

## Components (`@/ui`)

- **Button** (`ui/Button.tsx`): `primary` (the landing page's felt honey: `honey-felt` fill with the
  `felt-nap` texture, a dashed inner stitch, the `shadow-honey-felt` inner highlight and a pressed
  inset on active, `on-honey` text, D232; the one action that moves work
  forward, at most one per card or dialog, and the page-level create action such as New, Invite
  people, Sign in, D127; approvals hold for about 600 ms with `HoldButton`), `secondary`
  (the default: `line-strong` outline, every other action), `ghost` (`muted` text: Later, Cancel in
  dense rows), `danger` (only inside a confirmation). `outline` is the same as `secondary`. Radius 8,
  13 px medium label (14 at `lg`, 15 at `xl`). Destructive actions live in the "…" menu with a
  confirmation. A link that looks like a button uses `buttonClass({ variant, size })` on the `Link`.
- **Input / Textarea / Select / Field** (`ui/Input.tsx`): on `panel` with a `line-strong` edge;
  focus turns the edge honey with `shadow-ring-honey`; an error is a `danger` edge and one line of
  `danger` text saying what to do (`Field error`, which sets `aria-invalid`). The label sits above in
  13 px `ink` at weight 500 (the help line under the control stays `muted`). A textarea grows from
  52 px. A `Select` drops the browser's own arrow (`appearance-none`, the `select-chevron` utility)
  and draws a 14 px `subtle` chevron at the right, like the board's `h5-input`. A secret field
  (`first-run/SecretInput`) keeps its show / hide eye inside the field. Values that are code, URLs or
  IDs use `font-mono`.
- **Switch** (`ui/Input.tsx`): a real `button role="switch"`, 34 × 20 (`size="sm"` 26 × 16 for a
  header or a dense list), honey when on, `raised` when off, white knob. The row carries the label
  and a one-line description; the switch has no text of its own. On touch screens the default size
  takes taps in 44 × 44 around the track.
- **Tabs** (`ui/Tabs.tsx`): `pill` (the D69 pills), `segmented` (24 px pills inside a `line` frame
  with 2 px padding, for mutually exclusive modes such as Edit / Preview), `underline` (the agent run page:
  a 2 px `ink` underline).
- **Choice** (`ui/Choice.tsx`): a selectable card, `role="radio"` (or `checkbox` with `multiple`),
  `aria-checked` drives the look: `line-strong` edge, picked = honey edge on `panel` with
  `shadow-ring-honey`; `layout="row"` is the 40 px one-line version whose picked state takes the
  `waiting` ground; `unavailable` dims it (say why on the row).
- **CopyField** (`ui/CopyField.tsx`): a command, token or snippet to copy: the text in 12 px mono on
  `panel` with a `line` edge, wrapped (never cut), and a ghost "Copy" button that reads "Copied" for
  a moment. Every other copy action goes through `copyWithToast` or `useCopy` (`ui/copy.ts`), so a
  copy that fails always shows the same "Could not copy" toast.
- **LimitMeter** (`ui/LimitMeter.tsx`): a 3 px bar on `raised`, honey for the limit, `danger` when it
  is almost used up; the used percentage in mono above it (as on the Claude account page, D128) and
  the reset time under it. The bar fills with what is used.
- **Kbd** (`ui/Card.tsx`): mono 10.5 px, `line-strong` border, `rounded-xs`, `muted`. At most one per
  row, and **one per shortcut**: a combo is one key cap ("Ctrl+Shift+K", "⌘⇧K"), never a cap per key
  (`ShortcutKeys` in `app/CommandPalette.tsx` formats it with `formatShortcut`).
- **Card** (`ui/Card.tsx`): `line-strong` edge, `rounded-lg`, 12 px padding; `flush` for a card with
  a header strip (`panel`, `line` divider) and rows.
- **EmptyState** (`ui/EmptyState.tsx`, PLQ-706): a 44 px icon tile (`panel` with a `line-strong`
  edge, `muted` icon), a 15 px semibold title, one sentence of what goes here, one main action and
  at most one secondary, and an optional `hint` line in `subtle`. No exclamation marks, no
  illustrations of people. Plush art (`illustration`) only for the D114 brand moments (sign-in, first
  run, onboarding, the desktop pet); an ordinary empty list, board, column or page uses
  the icon. `ListEmpty` is the same pattern in a `line` box for a list that has no rows: an optional
  `title` (15 px semibold `ink`), the sentence (`children`, 14 px `muted`), an icon and at most one
  action.
- **ErrorState** (`ui/ErrorState.tsx`): the empty pattern with a `danger` icon. It says what failed
  ("Couldn't load the board"), the server's message (or "Nothing was lost"), the status and code as
  one `subtle` mono line, and one way forward: "Try again" (`primary`).
- **Loading** (`ui/Skeleton.tsx`): `SkeletonList` draws `raised` / `selected` bars in the shape of the
  rows that are coming, **after 300 ms**; before that, nothing (no flash on a fast answer). `Spinner`
  waits the same 300 ms (`--loading-delay`); only a button in flight shows it at once (`immediate`).
- **Banner** (`ui/Banner.tsx`): sits **above** the page, never over it, on `raised` with a `line`
  hairline under it: a dot (`danger`) or an icon, one line of what is wrong, one action. Used for
  the lost connection (`app/ConnectionBanner.tsx`, after a 3 s grace, with "Retry now") and the
  server / app version mismatch (`app/ServerContractBanner.tsx`).
- **AgentStateCard** (`ui/AgentStateCard.tsx`): **when an agent can't run.** The same card in chat,
  on the run page, on Home and in the Notice Island: an optional context line (agent · where), a
  neutral card with a chip and a title (why), a muted description (who pays, what happens next), an
  optional 3 px meter (limit, chain or wait), and the actions (the way forward first). Users: no AI
  account and an exhausted limit with "Hand off…" (`chat/components/message/payer.tsx`; D9: agents
  never run on someone else's account by themselves, so the card says so), waiting for or without a
  device (`DeviceWaitNotice`), paused at 95 %, interrupted by a restart (`agents/limit-pause-card.tsx`)
  and the chain brake (`agents/chain-brake-card.tsx`). "Didn't start" is a status chip with a
  `danger` mark; "Waiting for a device" is a neutral status chip with a dot (a device coming online
  is not a request to a person); only a pause or brake a person decides is the waiting chip.
- **Toast** (`ui/Toast.tsx`): a compact card on `island` with a `line-strong` edge and `shadow-float`,
  a 14 px icon (`done` check, `danger` mark, `muted` info), the message, an optional underlined
  action ("Open") and a close button. Everything that is not a decision or a message for me is a
  toast; those go to the Notice Island.
- **Dialog** (`ui/Dialog.tsx`, PLQ-714): on `bg` with a `line-strong` edge, `rounded-2xl` and
  `shadow-dialog` over the `scrim` (no blur). A 17 px title (`text-lg`) with one muted line under it
  and a ghost close button, the body in 16 / 20 px padding, and the footer on `panel` with a `line`
  divider: `[Cancel]` (ghost) then the one primary, right-aligned. Widths: `sm` 360 px (a
  confirmation, `ConfirmDialog`, which has no close button), `md` 440 px (the default), `lg` and `xl`
  for content that needs room. On a phone every dialog is a **bottom sheet**: full width, 16 px top
  corners, a 36 × 4 px grabber, rows of 48 px where it lists actions. No plush art in a dialog (D114).
- **Menu** (`ui/Menu.tsx`): a floating card on `island` with a `line-strong` edge, `rounded-lg`,
  `shadow-float`, 4 px padding; rows of 32 px (44 on touch), a 14 px `muted` icon, `selected` on
  hover and keyboard focus, a `subtle` hint or check at the right, `line` separators and 11 px
  `subtle` group labels; a destructive row is `danger` text and icon. Below `sm` the same items open
  as a bottom sheet (scrim, grabber, 48 px rows, 15 px text, 18 px icons). `MENU_SURFACE`,
  `MENU_ROW`, `MENU_SEPARATOR` and `MENU_LABEL` are exported for the few menus that are not a `Menu`
  (the status bar's right-click menu). The account menu marks the current organization and theme
  with a check at the right, not an icon swap.
- **Command palette** (`app/CommandPalette.tsx`): 600 px on `bg` over the `scrim`, 12 vh from the
  top: a 52 px search row, groups with 12 px `subtle` headings, rows with a 24 px `raised` icon tile
  (or the avatar), a muted second line, an unread count in `on-waiting` mono and the kind
  ("Channel", "Task") at the right, and a 34 px footer on `panel` with the keys. On a phone it fills
  the screen with a 56 px search row, a 44 px close button and 48 / 56 px rows, without the kind and
  the footer.

## Three control heights

Every clickable control is one of three heights, defined once in `styles.css`. The values depend on
the pointer: compact with a mouse (`pointer: fine`), touch-sized on touch screens (`pointer: coarse`),
so nothing tappable is under 44 px there (D113).

| Token | Mouse | Touch | Use |
| --- | --- | --- | --- |
| `--control-sm` (`h-control-sm`) | 28 px | 44 px | pills, segmented tabs, inline chips, dense toolbars |
| `--control-md` (`h-control-md`) | 32 px | 44 px | the default: buttons, inputs, selects, pill tabs and filters |
| `--control-lg` (`h-control-lg`) | 36 px | 44 px | dialog footers and the screen's main action, underline tabs |
| `--control-xl` (`h-control-xl`) | 40 px | 44 px | brand forms only: sign-in and first run fields and buttons (14 px text) |
| `--control-field` (`min-h-control-field`) | 44 px | 48 px | the big input boxes: the chat composer, the command palette |

- `Button` (`sm` / `md` / `lg` / `xl`, `icon-sm` / `icon`), `Input` / `Select` (`controlSize`) and `Tabs` /
  `NavTabs` already follow it. Don't set `h-7` / `h-8` / `h-9` on them; pick a size. Icons in
  controls are 14 to 16 px (`size-3.5` / `size-4`), stroke icons on a 24 px grid in `currentColor`.
- The touch values come from the tokens themselves, so a component needs no `pointer-coarse:`
  override to stay tappable.
- Menu rows are 32 px (44 on touch; 48 in a phone sheet).
- **Pills (`rounded-full`) are section tabs and filter choices** (D69). A static label (a state, a
  type, a scope) is not a pill: it is a chip (`<Badge>`).

## Tabs and filters are pills

One pill style for everything you pick from a small row (D69): `pillClass(selected)` from `@/ui`, used
by `NavTabs` (both variants) and the pill `Tabs`.

- 32 px high (`h-control-md`, 44 on touch), fully rounded, a 14 px medium label, 10 px side padding,
  6 px between pills, 14 px icons.
- **Inactive:** `text-muted`, no fill, the `line` hairline; hover adds `selected` and `ink` text.
- **Active:** the `selected` fill, `ink` text and the `line-strong` stroke. No honey fill: honey stays
  for the counter.
- **Counters** stay quiet inside the pill (`CountBadge tone="quiet"`), hidden at 0, "99+" above 99.
- **Section tabs** (`NavTabs`, D59) are links (`role="tab"`, `aria-selected`, roving tab stop with
  ←/→/Home/End, Enter or Space opens); the URL keeps the state.
- **Filter choices** with a small fixed set of options (Today / All, a status, a mode) are pill
  `Tabs` in the toolbar's `filters`. Longer or open-ended choices stay a `Select`.

## The search and filter row of a list view

Every list view under a section's tab bar (`NavTabs`, D59) has the same row for search, filters and
actions: `<SectionToolbar>` from `@/ui` (`ui/SectionToolbar.tsx`). Don't build a search field by hand.

- **Place:** directly under the tabs, a full-width band on the content plane (`bg-bg/95`, no border
  of its own, `py-3`). It is `sticky top-0`, so it stays visible while the list scrolls on every
  screen; a screen whose list scrolls in its own box puts the toolbar above that box. The row's max
  width matches the list below it and the page header (`width`: `narrow` 3xl, `medium` 5xl, `wide`
  6xl by default, `full`), with `px-4 sm:px-6` inside it (see "Page header").
- **Search on the left:** `search={{ value, onChange, placeholder, label, hint? }}` renders
  `SearchField`: `h-control-md` (32 px, 44 on touch) with a faint fill (`bg-fill`) and a hairline
  (`border-border`; the stronger stroke on hover, the surface and a honey ring on focus), a magnifier, the placeholder **"Search
  &lt;things&gt;…"** (`Search agents…`, PL `Szukaj agentów…`), a clear button while there is text, and
  Esc clears it (a second Esc on the empty field goes on to the dialog or page). A longer explanation
  of what the search looks at goes into `hint` (the tooltip), not the placeholder. It is 20 rem wide
  at most on sm+ and takes the row on a phone.
- **Filters after it, actions on the right:** `filters` (a default `Select`, pill `Tabs` for a small
  set of choices, a search mode) and `actions` (a default `Button` / `size="icon"`, a "…" `Menu`, a
  result count). The whole row is one height, `h-control-md` (32 px, 44 on touch). From `sm` up it
  wraps; nothing scrolls sideways.
- **On a phone the filters are one line** (below `sm`), like the section tabs: however many pills or
  selects a view has, they stay in one line that scrolls sideways inside the toolbar (never the
  page), with a fade and a chevron at the clipped edge, and the active filter is scrolled into view
  (on load and when it changes): a selected pill by itself, a `Select` off its "all" value when the
  view marks it `data-filter-active` (workflow runs, code search).
  A view with several selects puts them behind one quiet "Filter" button with the active count; active
  filters are removable chips in `below` (Tasks, D174).
  Under a search field the filter line takes its own row; without a search it shares the row with
  the actions when they fit (at least 10 rem for the filters). Every filter stays reachable: by
  swiping, by the chevrons, by Tab / ←/→. Filters keep their natural width there (no squeezed
  selects), and a filter line whose controls are all hidden on a phone (`hidden sm:block`) takes no
  space. Keep a phone row's actions short so the filters keep the line: a labelled action may become
  its icon below `sm` with the label kept as its accessible name (the Inbox's "Mark all as read").
  `SectionToolbar` does all of this; a view only passes `filters`.
- **A second row:** `below` for active filter chips or a note about the search; it disappears when
  it renders nothing.
- The view keeps its own behaviour: what the text filters, the debounce, the URL params (`?q=`,
  `?mode=`). The toolbar only reports the text. A view that only filters (no search) leaves out
  `search`.
- The page header keeps the screen's main action ("New agent"); the toolbar holds the list's own
  actions in one "…" in the top bar (new group, layout; D216).

## Grouped lists for row-shaped data

Data that reads as rows (workflow definitions and runs, automations, documents, files, installed
items, inbox items, devices, tokens, members, people) is **one grouped list**, not a card per item
(D69): `<ListGroup>` with `<ListRow>`s from `@/ui` (`ui/List.tsx`).

- **The group** (D227): one container, radius 12 (`rounded-xl`), a `line` stroke, no fill, no shadow; rows are
  separated by `line` hairlines. A list that cannot use `ListGroup` takes the same box from `LIST_BOX`. An
  optional small muted heading above it (`label`, e.g. "Installed", a date) with small actions.
  A list that needs a real title and an explanation (a settings list, "Your tokens") goes in
  `<ListSection title description actions>` (no title when the page title already says it, D220): the heading starts at the list's left edge, no card
  header around it.
- **A row** (D227): at least 64 px (`min-h-16`), 16 px side padding: an optional 40 px leading tile (a bare icon
  gets the `raised` tile by itself, `ListTile` elsewhere; an avatar is `lg`), the title (14 px, medium) with small extras after it (`titleExtra`: a
  version, a chip), one muted 13 px line in plain words (`description`, truncated), then trailing `meta` (the state in words or a chip,
  a time) and at most two `actions`. `metaBelowOnPhone` puts `meta` under the text on a phone, for a row with a chip and actions. Hover is `bg-hover`, the selected row `bg-selected`.
- **Row actions** ("…", Edit) appear on hover or focus with a mouse and stay visible on touch;
  a primary row action ("Run") passes `actionsVisible`. An open menu keeps them shown.
- **The whole row is the click target** when it opens something: pass `to` (+ `params` / `search`),
  `href` or `onClick`. The title becomes the real link or button and its hit area stretches over the
  row; meta and actions sit above it, so nothing interactive is nested inside a link.
- State chips stay as they are ("State lives in a chip"); a row is never tinted by its state.
- **Card grids stay where the picture is the point:** the
  Marketplace browse tiles ("All" shows three per category and, below `sm`, compact rows in one group: icon, name, one
  line, action; D208), the Images view in Files (the other views are rows with a 40 px preview). They take the token look: `bg-surface`, a faint
  stroke (`border-border-faint`, the default stroke on hover), radius 12, no shadow.
- **Workflows** (D227): "Running now" first (up to five runs: workflow and task, who started it, whose limit it uses, the state), then "Your
  workflows" with the description under the name. Nothing runs or a search is typed: only the workflows.
- **Automations** (D227): the line under the name says when and what ("On weekdays at 09:00: message to #general"), then one state (a chip
  when the last run needs attention, else the next or the last run), who it runs on behalf of, and the switch.
- **The Agents overview** (D183): work first, as `ListGroup` rows under the plain headings "Waiting
  for a person", "Working" and "Stuck" (agent and state chip, the task, then time and payer); my
  approval sits under its row. The other agents follow as
  cards (D226): `bg`, `line`, `rounded-xl`, the 40 px bee, name, role and one state in words ("Ready", the
  agent's own status line, or "Off"), never a hint at work the viewer cannot see. A run is named by
  `runTitle` (task, workflow step or conversation, else the first sentence), never by its raw prompt.
  With no work there are no work headings.

- **Kanban boards** (Tasks): a column is a flat lane on the content plane, no box: a
  32 px header row (status dot, name, a small count chip, a quiet "+"), then the cards. A card is a
  quiet card (`bg-surface`, `border-border-faint`, radius 12, no shadow at rest; hover adds the
  stronger stroke and the hover overlay; only the drag overlay floats with `shadow-lifted`); labels, due date, source and board are 20 px chips, priority is a word only when urgent or high, and a
  conversation or workflow run is an icon with a tooltip (D174). An empty lane is a small hint in the faint well (like
  `ListEmpty`), never a dashed box. A task with a workflow has one stage chip (D192) and, outside a done column, a 3 px bar on the card's bottom edge, one segment per stage in one neutral colour (D207); its panel starts with what waits
  for a person and one strip of stages: an icon and a word each, amber only for waiting. A wait is said once, in the row at the top: the chip above the strip and the badge under Context leave it out, and other states stay (D209). Evidence without a criterion and a cost of $0.00 are not shown. On a phone the lanes scroll sideways with snap. The task panel
  is flat sections (`ListSection`), its properties compact rows (empty ones are "Add…" actions), its comments chat bubbles (D70).

- **The Settings panel layout** (D113, PLQ-704): the content column is left-aligned, at most 780 px
  wide, 48 px from the menu on wide screens. It starts with the panel's name as the page
  title (22 px), its hint as one muted line and the scope chip with its sentence (D105), only when
  all its sections change the same people (D212). Inside
  Settings (`BoxedListSections`) every `ListSection` is a box: a `line-strong` stroke, radius 12, the
  heading row (title, description, actions) on `panel` over a hairline, then its content flush in the
  box; a `ListGroup`, `SettingsWell` or `ListEmpty` placed directly in it loses its own fill and
  radius, anything else gets 16 px padding, and the parts are separated by hairlines. Outside
  Settings `ListSection` keeps the flat look below.
- **A panel made of sections** (D212): the shell owns the 17 panels, a module contributes sections
  (`settingsSections`). A panel with one section shows it as is. With more, each section is a fold:
  its name, its hint while open, its current value while closed, its header actions and, when the
  sections differ, its scope chip. Only the section the address names (or the first) starts open; a
  link to a section scrolls to it. A closed section names what is not the default and what waits.
- **The Settings overview** (D212) is what `/settings` opens with: every panel in its group with its
  current value (`useValue`), and the hint where there is no cheap one. The line keeps its height
  while a value loads; an unknown or failed value stays blank, never a spinner or a guess. On a
  phone it is the way to pick a panel, and a panel starts with "All settings".
- **Long lists in Settings fold** (D212): one line per entry that opens to its form or description
  (integrations have a view of their own with an address, the built-in stop rules a `Disclosure`
  each), and settings that are rarely changed sit behind one `Disclosure` whose `summary` names what
  differs from the default (sounds). A list of exceptions shows only the exceptions and one "Add".
- **Settings sections** (D69): a Settings panel is built from `<ListSection title description actions>` for the heading (a section switch or a state chip
  goes in `actions`), then a `ListGroup` of `<SettingRow>`s (label, a hint that wraps, the control on
  the right; a wide control wraps under the text on a phone, `inline` keeps a switch at the end of
  the line) for switches and choices, or `<SettingsWell>` from
  `@/ui` (`ui/List.tsx`) for a form: the faint well (`rounded-xl bg-fill`, the fields padded 16 px)
  with the section's actions (`actions`) as its footer row under a `border-border-faint` hairline,
  right-aligned; `actionsStart` puts a destructive action or a short status ("Unsaved changes",
  "Updated …") at the far left of that row; `as="form"` makes the well the form. **Every Settings
  section with an actions row uses `SettingsWell`**: no actions floating under the fields on the
  content plane, no hand-made footer. A setting that saves on change (a switch, a radio card, a
  select) has no actions row. Something nested in a well (a sub-list, a code box) sits on `bg-surface` with a
  `border-border-faint` stroke. Sections are 20 px apart (`space-y-5`); a boxed section's description
  is 12 px (`text-small`). A create form for a list opens in a dialog (D63).
- **List actions in Settings** (PLQ-724), one pattern for every panel:
  - The panel's **main create action** ("Invite", "New project", "Create token", "Add stop rule",
    "Add remote agent") is the honey primary in the **page header**, at the right
    of the panel's title. A panel renders it with `<SettingsPageAction>` from `@/shell`, which portals
    it there (outside Settings it renders in place). It stays there when the list is empty.
  - A **secondary list** on the same panel (exceptions, project overrides, decision tokens, "Add a
    VPS") gets a small `secondary` button in its section header; more ways to do the same thing go
    into a "…" menu next to it.
  - In a panel made of sections the action sits in the **header of its section**, visible while the
    section is open. Only the panel's main thing may be primary there ("Add agent" for A2A is `secondary`).
  - **At most one primary per screen** for list actions: no honey button in a section header, in an
    empty state or in a row (a row's own action is `secondary`). A form's Save in its `SettingsWell`
    footer stays the primary of that form.
  - **Devices** is the exception: "Pair with a code" only finishes a pairing that started on the
    device, so it is `secondary` in the page header. Without a device the empty state holds the
    next steps: "Download the desktop app" (the screen's one primary; not inside the desktop app,
    whose own card pairs this computer) and "Add server (VPS)", which moves to the section header
    once there is a device.
  - **A setting says what applies now.** A default nobody has saved is marked as a default (the
    agent network: a `warning` chip "Default, not binding yet" and "Make it binding"; the
    organization's autonomy: the default level is selected with a "Default" tag), a narrower scope
    tags the level it inherits, and showing either writes nothing. Something that is not set up has
    no on/off switch: an integration gets one after its settings are saved.
  - **Every empty list** is a `ListEmpty` with an icon (and a `title` when the list is the panel's
    main one); it does not repeat the header's button.
  - A panel's content is always in section boxes: a bare list or empty card gets a `ListSection`
    with a title (Appearance's "Theme and language", Integrations' "Installed integrations").
  - In a member list the role column has one width and the remove button's slot is kept on every
    row, so the owner's row lines up with the rest.
- **The agent page and the agent form** use the same flat sections: the profile column has a short About,
  then closed `Disclosure`s (Details, Autonomy, Approval rules, Memory, Usage, Ratings) whose header
  names the current value (D174), "Delegate a task" is a `SettingsWell` form with "Run" in
  its footer, the work history a `ListGroup` of runs; the full-page agent form is flat sections with
  the one primary in `FormHeader`. Identity, personality, instructions, model and permissions, skills and
  apps are in view; network access, knowledge scope, code review and safety guards are in one "Advanced"
  fold whose closed row names every value that is not the default (D209). The section menu, a link to a
  part and a refused value open it; the row then says "Not saved". Numbers
  (usage, ratings) are quiet stat rows: the label muted on the left, the value right in `tabular-nums`.
  Option tiles inside a well sit on `bg-surface` with a faint stroke; the chosen one gets the honey
  stroke, never a tinted fill.
- **Dashboard widgets** (D69, D70): flat sections on the content plane, never a `Card`: a
  `ListSection` heading (the widget's actions on its right) over a `ListGroup` of `ListRow`s, a
  `ListEmpty`, or a faint `bg-fill` well (limit meters, the cost table). Numbers are quiet stat rows
  (the value on the right in tabular numerals), not big tiles; a state is a chip, an error its red
  icon. Only a box that holds actions is a `card-quiet` (the decision card, the one setup card "First steps" with the
  device as its first step, under "Waiting for you" when something waits, D177), and the
  Ask box is the chat composer's field. Lists show still bees: no drifting bee, no pulsing ring.
  Home is one column of 896 px (`HOME_COLUMN`, D225): the greeting, the composer, "Waiting for you", "Working now", due reminders,
  then folded lines. "Waiting for you" is one bordered list: decisions, failed runs, then up to four unanswered
  messages; its amber count is the decisions only (D177). A row has a 40 px bee of the asking agent or an icon tile, the title and one muted line.
  "Working now" has a card for each agent at work and takes no room when there are none.
  Four widgets fold to one line (`HomeFold`, D208, D225): "Since you left" says how much finished, failed and is new, and leaves out
  what is listed above; "Counters and status" is closed while all is fine, names every number that is not zero, and is open by itself
  when something is wrong, stuck or waiting that a visible "Waiting for you" does not list (otherwise it stays closed and says
  "Apart from what waits for you, everything is fine"); "Recent activity" and "Agent cost" start closed. The choice is remembered on that device.
  "My Claude limits" shows only when the menu and the status bar do not show the limits, and on a phone. A widget without content takes no room.
  "First steps" is on Home only, not in the Inbox.
- **All tasks** without a picked project (`tasks/AllTasks.tsx`, D225): a section per project with its columns that hold tasks,
  at most four cards each and "Open the board"; projects without tasks are one line at the end. Cards open the task; they are moved on the board of the project.
- **The task panel** (D225): title, status and assignee, what waits and the stages, then "Assign to an agent" (primary only while nobody
  is on the task), the description, context and comments. "Details" and "Activity" are closed `Disclosure`s; the closed row names the values.
- **A person's profile, a Marketplace item, Support** follow the agent page: a flat header (avatar or
  item icon, name, a muted line, chips, the main action on the right), then `ListSection`s: facts
  are a grouped `dl` well (the term muted), steps and links are rows, a form (the problem report,
  an item's version and installation) is a `SettingsWell` with its actions in the footer. The
  profile card is the same, without inner hairlines.
- **The Inbox**: a `ListGroup` of rows in the `ListRow` look (kind icon in a
  `ListTile`, title, a "from: preview" line, time, unread dot, and under the line a `waiting` chip when it needs a
  decision) on the left; the detail pane on the right is flat (no box, a hairline on its left),
  sticks while the list scrolls and scrolls its own conversation; on a phone it is a full view with
  its header pinned on top. Decision content is the module's quiet card; empties are `ListEmpty`.
- **Collapsible sections in Markdown** (`+++ Title` or `>>> Title`, closed by the same mark on its own line, as Linear writes them): a closed
  row with a chevron and the title (`ui/collapsible-sections.ts`, PLQ-967). The stored text keeps its marks.
- **Version history** (the channel document): the versions are a `ListGroup` (the author's avatar, the time as
  meta, the selected one `bg-selected`); the diff is flat (counts as muted text, the lines in a `bg-fill` well,
  only the inserted / deleted lines keep their colours).

## Sign-in and first run (D113)

The two screens before a session (`app/LoginPage.tsx`, `app/FirstRunPage.tsx`, `app/first-run`) are
brand moments. The logo is the app icon with "Hive5" (`app/brand/AppIcon.tsx`, the same mark as the
menu, D122, D123); the bees there fly (`FlyingBee`, mood `flying`: a slow hover with
buzzing wings, still under `prefers-reduced-motion`).

- **Sign-in** is two planes on wide screens: a brand panel on `panel` (logo, three flying plush bees with the Guide
  in the middle on `bg` tiles, "People decide. Agents do the work.") and the form column (360 px) on `bg`. On phones
  and narrow windows only the form column shows, with the logo and a flying Guide bee above the
  title. The title is
  `text-2xl`. In the desktop app a line under the title names the server in mono with a status dot
  and "change". Google comes first (secondary, full width), then "or with e-mail" and the password form,
  whose submit is the primary (honey) button; the first admin account form replaces both on a server
  without accounts. Errors are danger text under the form, never a toast.
- **First run** (desktop app, before a server is chosen): the app icon, "Welcome to Hive5" in
  `text-3xl` (`text-2xl` on phones) and one muted line, then the three paths as radio cards (`Choice`,
  arrow keys move; "Run on this computer" is unavailable outside the desktop app) with a mono line
  each, and the picked path's form in one `panel` card below (address and Connect; Docker status and
  Start; the VPS steps). "Connect to a server" is picked at the start. A path's busy state locks the
  cards. Connecting shows a working dot and "Connecting to Hive5…"; a failure is danger text under the
  address.
- **Signed in** (desktop app, the browser tab the Google sign-in returns to,
  `apps/desktop/src-tauri/src/auth_done.html`): one centred card with the app icon and a green check,
  "Signed in to Hive5" and one muted line; light and dark follow the system.

## First-run onboarding (D76)

The full-screen setup a person sees once after their first sign-in (`app/onboarding`), and the
project step alone when their org has no project left.

- **A brand moment, calm.** Flat `bg` with the honey glow, no shell. A 64 px header with the logo tile
  and "Hive5", and at the right "About two minutes" / "Step 2 of 5" / "All set" and "Finish later"
  (ghost) once the project step is behind. Under it, from `sm`, the steps as pills: a mono number, a
  check (`done` colour) for a step that was completed, the current pill on `selected`; a skipped step
  keeps its number. On phones the header shows the short honey segments and "Step 2 of 5" instead.
- **One centred column.** Each step: a centred title (`text-2xl`, `sm:text-3xl`) and a muted 15 px
  lead, then the step's own content (36 rem; the agent cards use the full 760 px) in the app's
  ordinary parts (`Field`, `Input`, grouped lists, `bg-fill` wells). The plush bee (`PlushArt`)
  appears only on Welcome and Done.
- **The footer is the only action row** (D63 in spirit), on a hairline: `[Back]` (secondary, arrow;
  the arrow alone on phones) at the left; `[Finish later]` (phone only), `[Skip for now]` (ghost,
  optional steps that are not done yet) and the primary at the right. The primary is a `size="lg"`
  submit of the step's form, so Enter works in every field; it says what happens ("Create project",
  "Use Online shop", "Add 2 agents", "Invite") and is off until the step can go on. Done's two buttons
  ("Talk to <agent>" outline, "Go to the Dashboard" primary) are in the same footer, at the right
  (D78). From `sm` a subtle line under it says skipped steps stay on the Dashboard as "First steps".
- **macOS:** the header carries `titlebar-pad`, so the logo starts after the traffic lights (D78).
- **Choices**: a project is a radio row in a grouped list (honey dot when picked, arrow keys move);
  an agent template is a `Choice` card (checkbox, three columns from `sm`) with the bee, the name, a
  square honey check and two lines of description; picked = a honey edge and `shadow-ring-honey`,
  never a fill; at most three, the rest are unavailable.
- **Motion**: each step rises in with `motion-pop` (6 px and a fade, opacity only under reduced
  motion); the bee bobs (`PlushArt`). Focus moves to the new step's heading.
- No toasts for success inside the flow (they would cover the footer on phones); Done summarises
  what was set up and what was left for later.

## The desktop Guide companion (D111, D112, D113)

- The companion window draws the brand bee (`app/brand/BrandBee`: honey body, two stripes, eyes,
  light wings) with a soft drop shadow on the transparent window; it never draws a stored emoji
  avatar. A honey dot with a hairline ring means the Guide's DM has something unread (honey, not
  amber and not red: news, not a wait, D111).
- The small Guide chat window is the ordinary chat view in the reduced shell (D112); its frame is
  part of the shell work (PLQ-695).

## Empty states

- **Inside a list** (no items, nothing matches the filter): `<ListEmpty action={…}>` from `@/ui`:
  one sentence and at most one button, centred in the same `line` box as the list (radius
  12), `font-sans`.
- **A brand moment** (the very first run of a section, a whole empty screen): `<EmptyState>` with
  the plush art and a `font-display` title (D113: plush bees stay for brand moments). Use it sparingly; a filtered list that comes back empty
  is never a brand moment.

## Run pages

- The workflow and agent run pages follow "Page header": a flat header. A workflow run has the status
  in its bar and the rest as one text line (D174). No tinted band under the header: not for an error, not for a waiting decision.
- **Agent run (D200)**, from top to bottom, all on one left edge at full width:
  1. Header: the title (the task's title) with the status chip, who pays when it is somebody else, "Stop" while it works and a "..." menu; below it one
     muted line with the live avatar, the agent, the time and the cost. No other chips.
  2. `Tabs` (`underline`) "Work" and "Changes", only when the run has changes to show. Right under the header, so they never move
     when a person switches or a next step comes and goes (D206). Each is one scroll area; nothing inside it
     scrolls on its own except long code. "Work" is a `max-w-4xl` column; "Changes" uses the full width.
  3. The next step (`run/NextStep.tsx`): one neutral `card-quiet` with a thin row per thing that needs a person (a chip, one
     sentence, the button at the right). Nothing to do: nothing is drawn. A new thing that needs a person is a row here, not a card.
  4. One message field, outside the tabs, so its text survives a change of the tab. Never add a second one.
- On a phone "Changes" shows code on the first screen (D206): one main button and a "..." menu, the file list folded to one line.
- **What the agent does now** is one line at the end of the steps (`run/RunStatusLine.tsx`, PLQ-998): the step that works, then
  "Done in 42 s" with the number of steps and errors. The end shows only to a person who watched the run finish: a run opened
  later has its time in the header. It is silent while the answer is written, while a person is awaited and after a failure.
- What is only good to know goes to "Details" at the end of "Work" (`run/RunDetails.tsx`). Its closed line names what differs from
  the default. Who pays, errors, blocked states and requests to a person never go there.
- An error is text with a red icon next to the status chip (D15), never a red band or a tinted box.
- Steps are a grouped list (`ListGroup`): the agent's activity rows, the steps of a private workflow
  run (a status dot on the step's kind, the state as a chip), artifacts. A failed row keeps a neutral
  background; its icon is red and its short outcome is a danger chip.
- A step with a tool call is one line that opens to what the agent sent and what came back (D238, `agents/ToolData.tsx`, the same
  in the chat): a command, a file or a change in readable form, else the raw input. A failed step is open from the start. Text
  over 8 lines fades out with "Show all"; each block has "Copy".
- Gate, decision point, "review manually", human task and manual result boxes are `card-quiet` with a
  `card-quiet-icon`, decided like the chat cards: a chip (a pending gate is `waiting`), no fill.
- Logs, step input / output and the run context are a plain mono block on `bg-fill`.
- A workflow run has two views (`Tabs`): "Overview" and "Diagram" (D179). Overview is one column
  (`max-w-4xl`): a headline that says what happens now, the one open decision or fix, the result so
  far, the steps. Other waiting items are rows under the open one. A pending gate's buttons stick to
  the bottom of the view, so they are on a phone's first screen.
- A gate with evidence shows, in this order: the criteria, the changes, the risks, the decision (D185). Each
  criterion has one chip with a word. An agent's claim is a neutral chip that says so, never `success`.
- The pull request of a run is a `card-quiet` right under what happens now: state chip, checks, reviews, commit, then either the
  reason why it cannot be merged or a secondary "Merge…" (D188). The full commit is in the confirmation.
- The check after a deploy is a `card-quiet` below it: one chip (`success` healthy, `danger` regression, `warning` not certain, neutral
  otherwise), one sentence that gives the reason, then the numbers (D193). Amber stays for the line in "Needs you".
- A step's readable result comes first; its log, raw output and raw input are in one closed fold, "Technical
  details" (open while a running step writes its log). An error stays outside it (D209). Ids show only inside.
- A time is said once: the run's in the header, a step's in its row. An opened step names a time only for an
  earlier attempt (D209).
- A field that takes variables has an "Insert variable" menu in its label row (`ui/InsertVariable.tsx`), never a
  list of `{{...}}` under it. A choice goes in at the caret (D209). Workflow steps and automations use the same
  menu; automations group it by where a value comes from.
- On the diagram a loop runs in its own lane beside the steps, with its label on the lane.

## Cursors: the hand means "clickable"

- A base rule in `styles.css` gives the pointer (hand) cursor to links, buttons, `summary`, `select`,
  checkbox / radio / file / range inputs, labels that wrap a checkbox, radio or switch, and the
  roles `button`, `link`, `tab`, `menuitem*`, `option`, `treeitem`, `switch`, `checkbox`, `radio`.
  Tailwind 4 no longer does this for `button`, so don't rely on the browser default.
- Make a clickable thing a `<button>` or a link (or give it the matching role); then the cursor
  comes for free. A plain `div` / `span` with `onClick` needs a role and keyboard handling, or at
  least `cursor-pointer`.
- Disabled controls (`:disabled`, `aria-disabled="true"`) show `not-allowed`. Text inputs, textareas
  and `contenteditable` keep the text cursor; drag handles use `cursor-grab` / `active:cursor-grabbing`.
  The rule has zero specificity, so a `cursor-*` utility on the element always wins.

## Motion: everything that opens also closes smoothly

One set of tokens in `styles.css`, used everywhere (D68, kept by D113: open 200 ms, close 150 ms,
drawers 500 ms). Durations: `--motion-instant` 50 ms,
`--motion-fast` 100, `--motion-normal` 150, `--motion-slow` 200, `--motion-slower` 300,
`--motion-drawer` 500. Curves: `ease-sharp` `cubic-bezier(.165, .84, .44, 1)` (most UI),
`ease-drawer` `cubic-bezier(.32, .72, 0, 1)` (sheets and drawers), `ease-heavy`
`cubic-bezier(.645, .045, .355, 1)` (symmetric, large moves).

| Token | Value | Use |
| --- | --- | --- |
| `--motion-enter` + `ease-enter` | 200 ms (slow), `ease-sharp` | something arrives: dialog, menu, popover, toast, tooltip |
| `--motion-exit` + `ease-exit` | 150 ms (normal), accelerating (`cubic-bezier(0.4, 0, 1, 1)`) | it leaves: faster than it came |
| `--motion-layout` + `ease-layout` | 200 ms (slow), `ease-sharp` | a size changes: sidebar width, folds |
| `--motion-drawer` + `ease-drawer` | 500 ms | a phone sheet or a drawer comes in from an edge |

- Spatial motion (D173) uses `motion/react` with a spring from `@/ui` (`spring.follow` for
  dragging, `spring.settle` for a release, `spring.soft` for panels and layout, `spring.noBounce`
  for frequent changes): the selected `Tabs` indicator (underline and segmented) slides with
  `layoutId`, and so does the selection in pill tabs
  (`NavTabs`, `Tabs variant="pill"`), all through `SelectionMark` from `@/ui`. A chat message that
  arrives while the channel is open rises in (`useArrivals`); loaded history does not. On the kanban a card that changes place (a move from its menu, another person, Linear) flies from its old spot to the new one above the lanes (`useCardMotion`, a copy in a fixed layer so the lane does not clip it); a new card rises in; a drag keeps dnd-kit's own motion. A changing count rolls (`RollingNumber`: up from below when it grows, down from above when it shrinks, tabular figures, no layout shift); `CountBadge` and the kanban lane counts use it. A line whose words change (the step of a working agent) rolls the same way (`RollingLine`), and each text stays for at least 600 ms, so quick steps do not flicker. The page content rises in 8 px when the user moves to another section (not on
  the first load, not inside a section: another channel, agent, tab or filter changes in place). It starts half visible, so the screen is never empty, and it is the only page transition: the router starts no view transition. `MotionConfig reducedMotion="user"` wraps the app.
- **What moves on the board** (D235): cards arrive in a wave, lane by lane, once per opening; a dragged card is lifted and leans with the speed of the hand (`LiftedCard`); a card that changes lane flies with a lift, the others make room; a card that leaves (filter, archive) fades where it stood; the dot of a lane that got a card answers (`useReceivedPulse`); the stage segments fill, and the one an agent works on has a light running through it.
- **What moves on a diagram** (D235, `workflows.css`, `EdgeMotion`, `graph-entrance`): steps arrive from top to bottom (under 350 ms), each line right after its step. In a run a light runs along the line into the step that works and another goes round its border; when the run moves on, a bee flies along the line, the finished step sends out one green ring, a failed one shakes once, and the view follows. Only `running` has a light: a step that waits for a person breathes in honey. In the editor a new step pops in and its line draws itself, a deleted one fades. Never transform an ancestor of a `Handle`: React Flow measures the handles, and the lines would end in the wrong place.
- **A decided row** in "Needs you" on Home (PLQ-999): the buttons give way to one line that says what was decided, for about a
  second, then the row folds and the count rolls down. It takes the place of the toast. If the server still lists the decision, the row comes back. Gates open on their run page and have no such line (D17).
- **Rows of a list** (D235): `ListGroup` moves its rows by itself (`useListMotion`): a new row rises in, a removed one fades, the others glide. Nothing moves when a list opens or is replaced as a whole. Use the hook for a list or a grid that is not a `ListGroup`.
- A pressed `Button` scales to 0.98 (not under reduced motion); a pressed clickable card to 0.995.

- Overlays use `usePresence(open)` from `@/ui` (it keeps the element mounted until its exit
  animation ends; `Dialog` also keeps its last content, so it does not shrink on the way out) plus a `motion-*` utility with `data-state`: `motion-fade` (backdrops,
  tooltips), `motion-pop` (dialogs on sm+, the palette, things rising from below), `motion-drop`
  (dropdowns), `motion-sheet` (phone sheets), `motion-drawer-left` / `motion-drawer-right`.
  Opacity plus a small translate or scale; nothing bounces.
- Height changes use `<Collapse open>` from `@/ui` (grid rows 0fr to 1fr), never `height: auto`.
  `Disclosure`, sidebar groups and the Notice Island card use it; native `<details>` unfold on
  engines that interpolate `height: auto` and fade in elsewhere.
- The left sidebar animates only its width; its content keeps the wide layout while the edge moves
  (clipped, no reflow) and switches to icons once it has narrowed. A restored state renders at its
  final size: nothing animates on page load.
- Closing gives focus back at once; the leaving element is `inert` while it animates out.
- Reduced motion: no movement; overlays change with a short opacity fade, sizes change instantly.

## The living mascot

- The agent in focus follows its state: idle breathes, thinking tilts, working and typing flap the
  bee's wings, waiting leans in with a honey hand cue, done hops once.
- Only the avatar **in focus** moves (agent page header, run page, profile card: `AgentAvatar live`
  or `Avatar mood`; in chat, the agent of a reply that is still being written). Lists show a still bee
  and, at most, a status dot.
- The plush bee (D120, D122) animates its body and two felt wings drawn behind the wingless art
  (`.mascot-wing`): a slow sway at rest, a buzz while thinking out loud, working, typing or done, a
  slow sway while waiting, and a buzz on hover inside a `group` card. Under `prefers-reduced-motion`
  nothing moves; the waiting cue stays as a still badge.

## Chat appearance (per person)

The conversation pane (DMs with people and agents, channels, threads) follows the look of a calm AI chat app (D70).

- **Per person.** Settings → Appearance sets the layout (Bubbles, the default, or Flat), text size (S / M / L), density and wallpaper
  (none by default: the flat plane). Stored in `UserSettings.chatAppearance`, read with
  `chatAppearanceOf()`; it changes only what this person sees, on every device. Every save carries
  `version: CHAT_APPEARANCE_VERSION`; a Flat stored without it was moved to Bubbles once (D72).
  Every option keeps working with the rules below.
- **Markup.** `MessageList` puts the choice on its box as `data-chat-*`; `MessageItem` marks its parts
  (`data-chat-part="avatar|content|header|bubble|tools|hover-time"`, `data-mine`, `data-grouped`). The look
  lives in `modules/chat/appearance/appearance.css`, so new message parts get it for free: put text in the
  bubble, cards (choices, approvals, work block, guest notes, attachments, reactions) under it.
- **The column.** Messages, the typing line, the composer and the cards pinned above the messages sit in one
  centred column (`CHAT_COLUMN`, ~736 px) on the flat content plane: no fill of its own, no header bar.
  Date separators are small muted text (12 px) in the middle, in a pill that sticks to the top while its day
  scrolls by: its own opaque fill (`bg-surface`, `surface-3` in the dark theme, so it stands off the plane and
  the bubbles) and a faint stroke, so messages passing under it never collide with the date.
- **Bubbles** (v2, PLQ-698). Only my messages sit in a bubble: `raised`, radius 14 with a 4 px corner at
  the lower right, 9 / 12 px padding, no stroke, no shadow, right-aligned without avatar or name.
  Everyone else's message is text on the plane under its avatar and the meta line, like the Flat layout.
  Honey is for mentions, links, my reactions and selection, **never a bubble fill**; no state colours in
  bubbles. On a wallpaper every message gets an opaque paper bubble. Up to 85 % of the row wide (the
  phone too).
- **Flat.** Every message, mine too, is text under a 26 px avatar and the meta line (the desktop board).
- **Meta line.** 13 px `muted`: the name in `ink` 500, then "· 10:05" and, when someone else pays,
  "· on Mati's limit". An agent is told apart by its square bee tile, not by a tag.
- **Text.** Message prose is the `chat` style: 14 px on a 21 px line on desktop, 15 / 22 on phones
  (S 13 / 19 and 14 / 21, L 16 / 24 and 17 / 25; compact density takes 2 px off the line). Text size scales
  message text only, never the rest of the app.
- **System messages** (D226): `text-small` `muted`, left-aligned in the message column in both layouts, the
  time in the avatar column. Never centred, so lists keep their marks.
- **Grouping.** Consecutive messages from the same sender within 5 minutes form a group: avatar, name and
  time only on the first; the rest show their time on hover (in the avatar column, or beside my bubble).
- **Actions.** With a mouse, react / reply in thread / "…" reveal on hover or focus as a small floating
  toolbar that never covers the name, the time or any bubble's text (`components/tools-placement.ts`, measured
  as it appears): beside the bubble on the side away from the name (right of others' bubbles, left of mine,
  past my hover time) when the row has room; otherwise over the bubble's far top corner with only its padding
  under the toolbar's edge, or under its far bottom corner when the name line, the message above or the top of
  the scroll viewport is in the way. Sandwiched between wide bubbles (neither edge clear) it sits inside its own
  bubble's far top corner, on its own padding and text only, so it never covers a neighbour. The flat layout
  keeps the toolbar at the row's top right, or inside its own text's top right when the message above reaches
  that corner. On touch screens there is no toolbar: a long press opens `MessageActionsSheet` (and a focusable
  "…" for keyboards). Reactions are small pills under the bubble (24 px, a 40 px hit area on touch).
- **Header.** A 44 px row under the top bar with a `line` hairline, left-aligned: the 26 px avatar (the
  profile) or # on a `raised` tile, the name (14 px, 500) and the status, topic or role in 13 px `muted`
  (under the name on phones); the name opens the channel's details dialog (D61), a 1:1 DM's profile or a
  group DM's members (D75). On the right: the module buttons (pinned workflows; the channel document is in the "…", D216), "Hand off…"
  (secondary, a DM with an agent), Notifications (the bell), Members (users icon and the count; channels
  and group DMs, D75), Search and "…" as quiet 28 px buttons; "Plan" and the autonomy chip live in the
  composer bar (D82). On phones Members, Search and "Hand off…" move into the "…"; an empty "…" is not
  shown. The conversation tabs sit in the top bar on desktop and in a row of 24 px tabs under the header
  on phones.
- **Composer.** One field on `panel` with a `line-strong` edge, radius 12, 14 px text (15 on phones, 16
  on touch screens so iOS does not zoom). "+" on the left opens the attach menu, which ends with the
  keyboard keys (Enter, Shift+Enter, @, /); there is no hint line under the field (screen readers get the
  keys with the field). Send is a 28 px honey button (radius 6, a ↵ key hint before it with something to
  send), muted when empty; "Stop · Esc" while an agent works on my turn. Placeholders: "Message <name>…",
  "Write in #channel…". On phones the composer is a `panel` strip with a hairline above: the bar's chips
  in a row on top, then a round "+", the field as a 44 px pill on `bg` and a round send button.
  One composer everywhere (D87): in every conversation the field takes the whole width, two lines
  high, over a bar (D82): "+" on the left, then the controls (slot
  `chat.composer.tools`), then Send. Where agents answer (a channel, a DM with an agent, a group DM
  with an agent) the controls are "Plan" for the next message (a quiet rounded chip with ⇧Tab, honey
  tint when on, the keys in the tooltip), then on the right where the agents work as two
  quiet 12 px chips (24 px, `line` stroke, radius 5), the repository ("Automatic") and my device ("Preferred device", with the
  Claude account it pays from when my devices use more than one, D85; the account only in the tooltip
  and the menu on a phone), the autonomy chip (keeps its word) and the agent's model as a muted label
  (hidden on a phone). A conversation of people only has the same bar with "+" and Send. The controls
  scroll sideways when they do not fit. There is no row above the field (no project line). A thread
  reply and an edited message keep the one-row field. The agent page's "Start a run" field is the same
  frame and bar (D84, D87): "Plan", the level of this run, the model and the round Run button (Ctrl/⌘+Enter; press-and-hold for Full). "Wait for me", the device, Decide and report and the network
  are in one "Options" fold whose closed label names every value that is not the default (D174). The frame lives in
  `ui/ComposerField.tsx` (`ComposerFrame`, `ComposerSendButton`).
- **Working.** A reply being written shows a shimmering status word ("Working…" before the first word,
  "Drafting…" while the text streams; `text-shimmer`: a brighter band moves across the muted text in a
  2 s loop, plain muted text under reduced motion). The agent's bee in that row moves (see "The living
  mascot"); a grouped row without its avatar puts the small bee next to the word. The typing line uses
  the same shimmer.
- **Work blocks** (an agent's steps under its reply) are quiet cards: the faint stroke, radius 12,
  13 px, no shadow; the summary line folds the steps.
- **Cards under a message** share that look through one class, `card-quiet`; in the conversation
  (`.chat-frame`) it is the v2 card: `line-strong` edge, radius 10, `bg`, 12 px padding: approvals, the plan, limit pauses, the chain brake, the flow budget, proposals,
  workflow gates, choice questions, the feedback form, review lines, "did not start on your account"
  and the one-line outcome of a decided card. A leading icon sits in `card-quiet-icon` (32 px tile,
  the faint fill, a muted 16 px icon). Pending and decided differ by chips and text (a "Waiting for
  you" chip and buttons vs a one-line outcome with its icon), never by a fill; wells inside the card
  (a plan, tool input) use `bg-fill`. The same quiet card holds the pieces around the conversation:
  the agent setup checklist pinned at the top of a new agent's DM (its steps are `ListRow`s, each state
  a check icon), the imported-conversation bar in the composer's place, the "waiting for a device" /
  "no device" notice (`DeviceWaitNotice`, also on run pages, workflow steps and automations) and
  "Add a device" on the Dashboard (its three ways are `bg-fill` wells).
- **Empty conversation.** The intro stays: a big avatar (an agent's bee) or #, the name, one line.
  A brand-new conversation is the v2 empty pattern (`EmptyState`): the 40 px avatar or # on a `raised`
  tile, one title and one line, no plush art (D113: plush only for brand moments).
- **The permission card** (`ApprovalCard`): one row with the waiting chip, the title and, on the right
  in `subtle`, the tool and the time; a shell command in a mono well on `panel` ("$ git push…"); the
  risk chips; then "Reject…" and "Always allow…" (secondary) on the left and the primary (Approve, or
  "Hold to approve" for high risk) on the right.
- **The decision card** (`ChoiceCard`): the question (14 px, 500), the hint, then one row per option: the
  key as a mono kbd, the label, "Recommended" in `muted` on the right; the picked row is on `selected`
  with a honey key.
- Wallpapers stay faint enough that `subtle` text keeps ≥4.5:1 on their darkest pixel in both themes; check
  that before making one stronger.
- **No composer** (an archived channel or tab, a public channel I only browse): the same quiet inline bar as
  the imported conversation (`ConversationStateBar`): an icon tile, one line of text, compact actions on the right.

## Sounds

- Eight short event sounds, all synthesized in `lib/sounds.ts` (no audio files), normalized to the same
  short-term loudness: sent (tick), mention (bzz + bell), DM (soft bzz), decision (double bzz),
  approval granted (two bells), run finished (honey drop), run failed (low buzz), handoff accepted
  (two notes).
- Each has its own switch in Settings → Notifications → Sounds, folded under "Customize sounds" (D212), under one master switch and volume.
- They never play for what is on screen, at most once per 3 s across tabs (the "sent" tick has its own
  short gap), and only after the first user gesture (autoplay policy).
- "On screen" means the same path **and** the same DM tab (`?c=`): a message in another tab of the
  open conversation still rings and still reaches the Notice Island (`lib/links.ts`).

## Notice Island

- What needs me while I'm elsewhere (mentions, DMs and agent replies, thread replies, approvals and
  other decisions, choice cards addressed to me, handoff requests) goes to the **Notice Island**
  (`app/notice-island`), not to a toast. Toasts stay for every other app message (saved, failed…).
- Desktop / browser md+: a 30 px pill on `island` (white in the light theme, near-black in the dark
  one) with a `line-strong` hairline and the float shadow, hanging just **under** the top bar,
  centred: a honey dot, who and what, and a small honey "Review" / "Open" cue. It never covers the
  bar, so the conversation tabs in the bar's `center` slot stay usable. Phones: the same notice as a
  full-width banner under the phone top bar.
- Hover (after a short settle), click or ⌥⌘N opens it into a card on the same `island` plane; actions come from
  modules through `notice.avatar` / `notice.actions` and reuse the real components (ApprovalCard with
  hold-to-confirm, ChoiceCard), drawn `bare`: no card inside the card. "Open" goes to the source.
- Several notices queue: a count on the pill, ←/→ and arrows in the card. A waiting decision keeps the
  stage; plain messages queue behind it. Messages leave 8 s after being shown (never while hovered,
  focused or in a hidden window); decisions stay until resolved or put off with "Later".
- The open card (PLQ-706): the header names the kind and the time ("Permission · 2 min") with the
  queue arrows and "1/3"; the body is the title, the module's actions, then a footer with "Later" /
  "Hide" on the left and "Open" on the right.
- Esc collapses and returns focus; each arrival is announced once (polite). Motion: the pill drops
  out of the title bar, the card unrolls downward and rolls back up on collapse, the pill rises away
  when the last notice leaves; reduced motion: a plain fade.

## Forms: one pattern (D63)

Every create / edit form puts the same actions in the same places.

**Full-page forms** (new / edit agent, edit automation, knowledge document, marketplace item,
new channel from a template) use `<FormHeader>` from `@/ui`:

- Left: a back arrow, then the title (and a status chip, e.g. "Draft").
- Right, always in this order: `[…]` (if there is anything for it) `[Cancel]` `[Secondary]` `[Primary]`.
  The primary says what happens: "Create …" for a new item, "Save" for an edit.
- **Exactly one primary per form**, in the header. No second submit under the form, no sticky bar:
  the header sits above the scrolling body, so it never scrolls away. The header button submits
  the form with `form={formId}`, so Enter in a field still submits.
- The primary is off while saving and, on an edit, until something changed. Short forms (one or two
  required fields, most dialogs) also keep it off until the required fields are filled. Long forms
  keep it on: pressing it marks the fields that need fixing (a disabled button can't say why).
- **Destructive actions** (Delete, Delete draft) live in the header's `…` menu, marked `danger`,
  and confirm with `ConfirmDialog`. Never next to Save.
- On phones the back arrow is the way out and the Cancel label is hidden to give the title room.
- Leaving with unsaved changes (back arrow, Cancel, a sidebar link, browser back) asks
  "Discard unsaved changes?": `useLeaveGuard(dirty)` from `@/shell` (it also covers reload and
  closing the window). Call `allowLeave()` right before navigating away after a successful save.
- A form whose actions change with its step (the channel template picker, then its form) draws
  them itself and portals them into `FormHeader`'s `actionsSlot` (or the dialog footer).

**A new automation is a wizard** (D211, `automations/editor/use-automation-wizard.tsx`) in a `WizardDialog` over the list (D217):
When, What, Check. "Next" stays on; pressing it marks what is missing in that step. Check sums the automation up in
plain words with a "Change" button per step, suggests a name, and always shows who pays (D9). Editing keeps the full
form on one page, built from the same parts. In both, the time zone, server downtime, where to run, the deduplication
key and the description are under one "Advanced" fold whose closed row names every value that is not the default.
Variables are behind an "Insert variable" button at the field that takes them and go in at the cursor; the menu offers
only the ones that exist at that action.

**Connecting GitHub or Sentry is a wizard** (D213, `automations/connect/IntegrationWizard.tsx`) in a `WizardDialog`:
Token, Test, Repositories / Projects, Events, Done. A "Not set up" row opens it; the full form stays for editing. The
test runs before anything is saved, and "Tested" is shown only for a test that passed in this wizard. A secret is
visible only until it is saved.

**Dialog forms** use the `Dialog` footer: `[Cancel]` (ghost) `[Primary]`, right-aligned. A
secondary or destructive action that belongs to the dialog (Archive, "All settings") sits at the
far left of the footer (`mr-auto`), apart from the pair. A stepped dialog's "Back" is ghost too.

**Wizards** (`Wizard`, `WizardDialog` from `@/ui`, D210) set up something in steps: numbered steps with
labels (on a phone "Step 2 of 5" and a bar), the step's heading and one line under it, then the fields.
The footer is `[Back]` (ghost) at the left and `[Skip]` (ghost, only for an optional step) `[Next]`
(primary) at the right. Focus goes to the heading of the new step, Enter in a field continues, a done
step can be pressed to go back. The page owns the state and saves in `onNext`; an error stays in the
step. The real thing is created as early as possible, and a later failure says that it exists.

**A wizard over existing settings** (agent safety, D214) saves nothing before its review. The review lists every
value: "now → after", or a neutral "Unchanged" chip; a value that gets looser has the chip "Looser than now"
(`tone="warning"`) and "Keep as it is". After a partial save the saved rows say "Saved" and the button "Save the rest".

**Tabs in a dialog** (project settings) keep every opened tab mounted. A tab with unsaved changes has a
dot, one with an error a caution icon, both with words for a screen reader. Save covers all tabs and
opens the tab with an error; a form with its own Save reports itself with `useUnsavedPart(dirty)` from
`@/shell`, and closing asks first and names the tabs.

**Settings sections** (profile, integrations, agent network, chain brake, gate rules, team limits,
Tailscale) keep their actions in the footer row of their `SettingsWell` (see "Settings sections"
under "Grouped lists"), right-aligned: `[Undo / Reset / Cancel]` (ghost) `[other]` (outline)
`[Save]` (primary); a destructive one (Disconnect, Delete project rules) at the far left of that row
(`actionsStart`). A Save saves only its own section.
A "new item" form in a Settings section opens as a dialog form, never as an inline band.

**Shortcuts**: ⌘/Ctrl+S saves the knowledge document, the workflow and the channel document;
⌘/Ctrl+Enter submits the agent run prompt and a task comment. They are **not** written on the
form (no "Ctrl+S" hints, no shortcut in a placeholder): they are listed in the shortcuts help
(⌘/) and shown in the primary button's tooltip with `shortcutTooltip(label, 'mod+s')`, which
says ⌘ on macOS and Ctrl elsewhere.

Editors that are tools rather than forms (the workflow graph editor, the channel document) keep
their own toolbar, but follow the same rules: Save is the rightmost primary, leaving with unsaved
changes asks first, shortcuts live in tooltips. Such a toolbar is one row of compact controls
(`size="sm"`, 24 px) from a laptop with the sidebar open (1280 px) up: as the editor narrows (a
container query on the toolbar, not the window) secondary actions keep their icon and lose their label
(the label stays as the accessible name and tooltip), settings that are rarely changed sit in its "…"
menu, and on a phone the actions take a second row. The workflow editor's side panels are flat on the
content plane (hairline `border-border-faint`, sentence-case section headings, wells and lists in
`bg-fill`); its steps are quiet cards (`bg-surface`, the default stroke, radius 12, no shadow) and the
selected step is a honey outline, never a fill.

- The knowledge document editor keeps `FormHeader` (D63: back, Cancel, Save rightmost with ⌘/Ctrl+S in its
  tooltip); its write / preview / side-by-side switch and "Link to a document" sit in one quiet row of
  compact pills (24 px, a hairline under it) above the text. A row of inline edit fields in a list
  (a memory entry) becomes a dialog form.
