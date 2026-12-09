# Hive5 design rules

Short, enforceable rules for the shared design layer (`apps/web/src/styles.css`, `apps/web/src/ui/*`).
The look itself is honey gold, plush felt bees, warm paper neutrals; these rules keep it calm.
Density, type, surfaces and motion follow a code editor / a chat app (D68): compact on desktop, touch-sized on
touch screens, flat surfaces with hairline strokes.

## Type

- UI text is the **system face** (`font-sans`: SF Pro on Apple, Segoe UI Variable on Windows), nothing
  to load. **Nunito** (`font-display`) is the brand face, only for brand moments: the splash, login
  and first run, empty states, mascot moments (profile cards). Page titles, section and card headings
  are `font-sans`, semibold.
- The scale (size / line height, set in `styles.css`, so the Tailwind classes already use it):

  | Class | Size | Use |
  | --- | --- | --- |
  | `text-2xs` | 10 / 12 | tiny counters |
  | `text-xs` | 11 / 14 | meta: times, counts, hints, chips |
  | `text-sm` | 13 / 18 | **UI body** (the page default) |
  | `text-base` | 15 / 22 | reading text |
  | `text-lg` | 17 / 22 | card / dialog titles that need weight |
  | `text-xl` | 19 / 26 | page titles |
  | `text-2xl` / `text-3xl` | 22 / 28, 26 / 32 | rare large titles |

- Tracking tightens slightly with size (-0.005 em at 13 px to -0.022 em at 26 px); don't add `tracking-*`
  to body text. Chat message text has its own size (15 px by default, S / M / L in Appearance).
- Weights: 400 body, 500 labels and buttons, 600 headings. `tabular-nums` wherever numbers tick.

## Surfaces and strokes

- **No shadows on resting surfaces.** Cards, rows and lists are flat: `bg-surface` + a hairline
  `border-border`. `shadow-raised` is `none`; only floating layers keep a shadow (`shadow-lifted` for
  drag overlays and popovers, `shadow-pop` for menus, dialogs and the palette).
- **Strokes are the ink at a low alpha** (`color-mix` with `--color-fg`), so they stay warm and sit
  right on every surface: `border-border-faint` (~5 %), `border-border` (~9 %, the default),
  `border-border-strong` (~16 %, inputs and outline buttons).
- **Hover and selection are overlays of the ink**: `bg-hover` (~6 %) for a row or a ghost control
  under the pointer, `bg-selected` (~8 %) for the selected row. A clickable card answers with a
  stronger stroke and the hover overlay, and presses in slightly; it does not lift.
- **The sidebar follows the theme.** In light mode it is one step darker than the page (the ink at
  ~4.5 % over `bg`), in dark mode one clear step darker than the content (OKLCH L ~0.12 against
  ~0.16, the step a code editor uses; warm hue kept, its text AA); there is no border between it and the content
  (see "Shell"). Its markup uses only semantic tokens: `text-sidebar-fg` / `text-sidebar-muted` /
  `text-sidebar-ink` (the strongest ink: the active label, names) and the ink's alpha steps
  (`border-sidebar-ink/10`, `bg-sidebar-ink/5`); never `white` / `black` utilities. The Notice Island
  stays a dark pill in both themes.
- **Radii:** `rounded-xs` 2, `sm` 4, `md` 6, `lg` 8 (controls), `xl` 12 (cards, grouped lists),
  `2xl` 14 (dialogs), `3xl` 16 (menus, whose rows are 32 px with a 10 px radius), `4xl` 20; chat
  bubbles 18.
- Colours are unchanged by this (D68): the palette, honey and the warm neutrals stay as they are.

## Shell: two flat planes

The app window is two planes, nothing more (D68, a code editor / a chat app):

- **The chrome**: the sidebar, the top bar (the macOS title bar row) and the status bar, on
  `bg-sidebar`. On phones the top bar, the bottom tab bar and the drawer use the same tone. The bottom
  tab bar steps aside while the on-screen keyboard is up (a focused text field and a viewport at
  least 150 px shorter, `useSoftKeyboardOpen` in `lib/soft-keyboard.ts`) and comes back on blur, with
  no transition (the keyboard already animates).
- **The content plane**: `<main>` on flat `bg`, one step lighter than the chrome. That tone step is
  the only separation: no border, no rounded "sheet" outline, no shadow, no gap frame around the
  content.
- **Sidebar rows** (sections): ~260 px wide (`w-65`), rows `h-control-md` (28 px, 40 on touch),
  `rounded-lg` (8), inset 8 px from the sidebar edge, 16 px icons in `text-sidebar-muted`, 13 px
  labels in `text-sidebar-fg`. Hover is the `bg-hover` overlay; the active row is `bg-selected` with
  `text-sidebar-ink` (medium weight) and its icon in honey ink (`text-accent-hover`, ≥3:1 on the
  selected row in both themes; the bright `accent` is ~1.5:1 on the light sidebar). Counters are
  small and quiet: `<CountBadge tone="quiet">` (honey ink on honey-soft, 16 px). Section labels are
  small and muted. Marketplace, Support and Settings sit at the bottom, the account row under a
  hairline. Collapsed (⌘\): 56 px wide, 32 px icon tiles with tooltips.
- **The status bar** keeps its items but stays quiet: 24 px, 11 px `text-sidebar-muted`, the chrome
  tone, no top stroke.
- **The honeycomb is a brand moment**, not a page background: `bg-honeycomb` belongs to the login and
  first-run screens (the splash has its own scene, empty states their plush art). Ordinary app pages
  are flat `bg`.

## Sidebar: pinned agents, conversation rows, headings, counters

The chat section's lists (nested under the Chat row, and the phone drawer) follow a chat app's sidebar
(D71): big mascot tiles on top, a messages-app list below.

- **Pinned agents** (`modules/chat/PinnedAgents.tsx`): the agents I pinned, as tiles, three per row
  (the ~220 px chat column and the 256 px phone drawer alike). A tile is a button: the agent's still
  plush bee at 56 px (`Avatar size="tile"`), its name under it in 11 px, `rounded-xl`, hover `bg-hover`,
  the open DM `bg-selected`. Live state is a dot on the bee (working pulses, waiting is the waiting
  colour), never an animation: a list is not the avatar in focus ("The living mascot"). Unread is a
  quiet counter on the tile's corner (honey for mentions). Its name for screen readers says it all:
  "Bug Triager, working, 2 unread". An agent without any avatar shows one of the six default plush
  bees (`/mascots/default-<n>.webp`, always the same one per agent), never initials. A click opens the DM (created the first time); ←/→/↑/↓ move
  between tiles. **Nothing pinned:** the agents of my most recent 1:1 DMs (up to six) under "Recent
  agents", so the grid is never empty for someone who talks to agents; no agent DMs and nothing
  pinned: no grid.
- **Pin / unpin** ("Pin to sidebar" / "Unpin from sidebar"): the tile's "…" (and right click), the
  "…" of a DM row with an agent, the agent card's "…" on the Agents overview and the pin button on
  the agent page. Stored per person and org in `UserSettings.pinnedAgents` (at most nine, in pin
  order), so it follows me to every device.
- **Conversation rows** (`modules/chat/sidebar-rows.tsx`: Unread, Messages): at least 44 px (52 on
  touch), `rounded-lg`, inset like the other sidebar rows. A 36 px face (an agent's still bee with its
  dot, a person's avatar with presence, a `#` / lock tile for channels), the name in 13 px medium
  (semibold while unread) with the time of the last message on the right in 11 px muted (`14:05`,
  "Yesterday", a weekday within the week, then `28 Nov`, with the year when it is not this year), and
  one muted 11 px line with that message: "You: …" for mine, "Name: …" in channels and group DMs, the
  text alone in a 1:1 DM. The counter sits at the end of that line. Lists are `<ul>` with ↑/↓ between
  rows; a row's "…" appears on hover or focus (it takes the time's place).
- **Channel rows** in categories stay compact single-line rows (28 px, 40 on touch) with the `#`
  glyph: a long channel list stays scannable and draggable; unread channels move up into "Unread",
  which has previews.
- **Headings** ("Pinned", "Unread", "Channels", "Messages", the person's categories) are sentence
  case, 11 px medium, `text-sidebar-muted`, never uppercase; categories collapse as before; "+" is a
  quiet icon button.
- **Counters** in the sidebar are the quiet counter (`CountBadge tone="quiet"`): section rows, the
  collapsed sidebar's icon badge, the filter switch, collapsed categories, reminders, conversation
  rows and tiles. Solid honey only where something is addressed to me: @mentions (the Mentions filter,
  a mentioned channel). The waiting state keeps amber (see "State lives in a chip").

## Page header

Every section screen starts with `<PageHeader>` from `@/ui` (Dashboard, Agents, Workflows,
Automations, Knowledge, Files, Marketplace, Support, Settings, Team, People, Reminders, and detail
pages that use it). Screens with a header of their own (the Tasks board with its board switcher, the
agent page with its live avatar) follow the same rules:

- **A title and one short line**: the title is 17 px on phones, 19 px from `sm` (`text-lg sm:text-xl`),
  semibold, system face; the description is one muted 13 px line that truncates. No icon tile next
  to the title: the sidebar already shows the section's icon. A detail page may put a back link
  before the title (`back`), never a decorative icon. The agent page keeps its live avatar (a mascot
  moment).
- **The screen's main action on the right** (`actions`): the honey primary `Button` (default size),
  plus at most a secondary and the "…" menu (D61). On a phone the actions wrap under the title.
- **Flat, on the content plane**: no band, no surface fill, no bottom border. 16 px top padding on
  phones, 24 px from `sm`; 12 / 16 px down to the tabs.
- **One left edge**: the header, `NavTabs`, `SectionToolbar` and the content share one max width
  (`width`: `narrow` 3xl, `medium` 5xl, `wide` 6xl by default, `full`; `PAGE_WIDTH` in
  `ui/page-width.ts`), with the side padding inside it (`mx-auto max-w-* px-4 sm:px-6`, like the
  content's `mx-auto max-w-* p-4 sm:p-6`). So the title, the first tab, the search field and the list
  start at the same x.
- **One width per section** (D69): the header and the tab row have the same width on every tab of a
  section, the section's widest (Agents, Workflows, Automations, Tasks, Knowledge and Files `wide`, Settings and Support `narrow`; D78), so
  the title never jumps when you switch tabs. A tab whose content is narrower (Agents → What Hive5
  decided, Knowledge → My memory) keeps the section's frame and **left-aligns** its narrower column
  in it: `<div className={cn('mx-auto w-full p-4 sm:p-6', PAGE_WIDTH[section])}><div
  className="max-w-3xl">…`. Never centre a narrower column under a wider header.
- **Tabs** (`NavTabs`, D59) sit flush under the header as a row of **pills** (D69, see "Tabs and
  filters are pills"): the first pill starts at the title's edge, no hairline under the row, a quiet
  counter inside the pill (`CountBadge tone="quiet"`, e.g. the Inbox badge, D62). On a phone a row
  wider than the screen scrolls sideways with a fade and a chevron at the clipped edge; from `sm` up
  the pills wrap, nothing scrolls sideways.

## State lives in a chip, never in the card

- Cards, rows, tiles and panels are **neutral surfaces** (`bg-surface` / `bg-surface-2`, `border-border`).
  No state-tinted backgrounds (green, red, amber fills) and no state-coloured borders on a card.
- A state is shown by a **chip with an icon and a word**: `<Badge tone="…">` from `ui/Badge.tsx`.
  The icon carries the colour (✓ green for success, ! red for an error, ⚠ for a caution, a blue dot for
  "in progress"), so the state also reads without colour.
- **Amber means one thing: something waits for a person.** A decision, an approval, an agent or a
  workflow blocked on you. Use `tone="waiting"` (the only tinted chip: `bg-waiting-soft text-waiting-ink`
  with a hand icon) and the `waiting-*` tokens. Everything else that used to be amber (needs
  configuration, not installed, experimental) is `tone="warning"`: a neutral chip with a caution icon.
- Honey (`accent`) stays the brand: the primary button, selection, unread counters, focus rings.
- Alerts that stop work (an error banner, a failed request) may keep a soft danger tint; that is a
  message, not a card.

## Three control heights

Every clickable control is one of three heights, defined once in `styles.css` (D68). The values
depend on the pointer: compact with a mouse (`pointer: fine`), touch-sized on touch screens
(`pointer: coarse`), so nothing tappable is under 40 px there.

| Token | Mouse | Touch | Use |
| --- | --- | --- | --- |
| `--control-sm` (`h-control-sm`) | 24 px | 40 px | dense toolbars, filters, secondary actions in rows |
| `--control-md` (`h-control-md`) | 28 px | 40 px | the default: buttons, inputs, selects, pill tabs and filters |
| `--control-lg` (`h-control-lg`) | 32 px | 48 px | the screen's main action, in-page underline tab bars |
| `--control-field` (`min-h-control-field`) | 44 px | 48 px | the big input boxes: the chat composer, the command palette |

- `Button` (`sm` / `md` / `lg`, `icon-sm` / `icon`), `Input` / `Select` (`controlSize`) and `Tabs` /
  `NavTabs` (pills = md; the in-page underline `Tabs` = lg on a mouse and md on touch) already follow it. Don't set
  `h-7` / `h-8` / `h-9` on them; pick a size. Icons in controls are 14 to 16 px (`size-3.5` / `size-4`).
- The touch values come from the tokens themselves (a `pointer: coarse` media query in `styles.css`),
  so a component needs no `pointer-coarse:` override to stay tappable.
- Menu rows are 32 px (40 on touch).
- **Pills (`rounded-full`) are section tabs and filter choices** (D69, see below). A static label
  (a state, a type, a scope) is not a pill: it is a chip with an icon (`<Badge>`, "State lives in a
  chip").

## Tabs and filters are pills

One pill style for everything you pick from a small row (D69, like a code editor's Automations and
Customize screens): `pillClass(selected)` from `@/ui`, used by `NavTabs` (both variants) and the pill
`Tabs`.

- 28 px high (`h-control-md`, 40 on touch), fully rounded, a 13 px medium label, 10 px side padding,
  6 px between pills, 14 px icons.
- **Inactive:** secondary text (`text-muted`), no fill, the default hairline (`border-border`);
  hover adds `bg-hover` and the primary text.
- **Active:** the `selected` fill (`bg-selected`), the primary text and the stronger stroke
  (`border-border-strong`). No honey underline, no honey fill: honey stays for the counter.
- **Counters** stay quiet inside the pill (`CountBadge tone="quiet"`), hidden at 0, "99+" above 99.
- **Section tabs** (`NavTabs`, D59) are links (`role="tab"`, `aria-selected`, roving tab stop with
  ←/→/Home/End, Enter or Space opens); the URL keeps the state. The settings group's panels are a
  second row of the same pills (`variant="pill"`).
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
  `SearchField`: `h-control-md` (28 px, 40 on touch) with a faint fill (`bg-fill`) and a hairline
  (`border-border`; the stronger stroke on hover, the surface and a honey ring on focus), a magnifier, the placeholder **"Search
  &lt;things&gt;…"** (`Search agents…`, PL `Szukaj agentów…`), a clear button while there is text, and
  Esc clears it (a second Esc on the empty field goes on to the dialog or page). A longer explanation
  of what the search looks at goes into `hint` (the tooltip), not the placeholder. It is 20 rem wide
  at most on sm+ and takes the row on a phone.
- **Filters after it, actions on the right:** `filters` (a default `Select`, pill `Tabs` for a small
  set of choices, a search mode) and `actions` (a default `Button` / `size="icon"`, a "…" `Menu`, a
  result count). The whole row is one height, `h-control-md` (28 px, 40 on touch). From `sm` up it
  wraps; nothing scrolls sideways.
- **On a phone the filters are one line** (below `sm`), like the section tabs: however many pills or
  selects a view has, they stay in one line that scrolls sideways inside the toolbar (never the
  page), with a fade and a chevron at the clipped edge, and the active filter is scrolled into view
  (on load and when it changes): a selected pill by itself, a `Select` off its "all" value when the
  view marks it `data-filter-active` (Tasks, workflow runs, code search).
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
  actions ("New group", layout "…").

## Grouped lists for row-shaped data

Data that reads as rows (workflow definitions and runs, automations, documents, files, installed
items, inbox items, devices, tokens, members, people) is **one grouped list**, not a card per item
(D69, like a code editor's Automations list): `<ListGroup>` with `<ListRow>`s from `@/ui` (`ui/List.tsx`).

- **The group:** one container, radius 12 (`rounded-xl`), a very faint fill (`bg-fill`, the ink at
  ~3 %), no shadow, no outer stroke; rows are separated by hairlines (`border-border-faint`). An
  optional small muted heading above it (`label`, e.g. "Installed", a date) with small actions.
  A list that needs a real title and an explanation (a settings list, "Your tokens") goes in
  `<ListSection title description actions>`: the heading starts at the list's left edge, no card
  header around it.
- **A row:** at least 48 px (`min-h-12`), 16 px side padding: an optional 32 px leading tile (icon,
  avatar, a still mascot), the title (13 px, medium) with small extras after it (`titleExtra`: a
  version, a chip), one muted second line (`description`, truncated), then trailing `meta` (chips,
  a time) and `actions`. Hover is `bg-hover`, the selected row `bg-selected`.
- **Row actions** ("…", Edit) appear on hover or focus with a mouse and stay visible on touch;
  a primary row action ("Run") passes `actionsVisible`. An open menu keeps them shown.
- **The whole row is the click target** when it opens something: pass `to` (+ `params` / `search`),
  `href` or `onClick`. The title becomes the real link or button and its hit area stretches over the
  row; meta and actions sit above it, so nothing interactive is nested inside a link.
- State chips stay as they are ("State lives in a chip"); a row is never tinted by its state.
- **Card grids stay where the picture is the point:** the Agents overview (mascot cards), the
  Marketplace browse tiles, image grids in Files. They take the token look: `bg-surface`, a faint
  stroke (`border-border-faint`, the default stroke on hover), radius 12, no shadow.

- **Kanban boards** (Tasks, like an issue tracker): a column is a flat lane on the content plane, no box: a
  32 px header row (status dot, name, a small count chip, a quiet "+"), then the cards. A card is a
  quiet card (`bg-surface`, `border-border-faint`, radius 12, no shadow at rest; hover adds the
  stronger stroke and the hover overlay; only the drag overlay floats with `shadow-lifted`); labels,
  due date, source and board are 20 px chips. An empty lane is a small hint in the faint well (like
  `ListEmpty`), never a dashed box. On a phone the lanes scroll sideways with snap. The task panel
  is flat sections (`ListSection`), its properties one grouped well, its comments chat bubbles (D70).

- **Settings sections** (D69): a Settings panel is flat sections on the content plane, never a
  `Card`: `<ListSection title description actions>` for the heading (a section switch or a state chip
  goes in `actions`), then a `ListGroup` of `<SettingRow>`s (label, a hint that wraps, the control on
  the right; it wraps under the text on a phone) for switches and choices, or `<SettingsWell>` from
  `@/ui` (`ui/List.tsx`) for a form: the faint well (`rounded-xl bg-fill`, the fields padded 16 px)
  with the section's actions (`actions`) as its footer row under a `border-border-faint` hairline,
  right-aligned; `actionsStart` puts a destructive action or a short status ("Unsaved changes",
  "Updated …") at the far left of that row; `as="form"` makes the well the form. **Every Settings
  section with an actions row uses `SettingsWell`**: no actions floating under the fields on the
  content plane, no hand-made footer. A setting that saves on change (a switch, a radio card, a
  select) has no actions row. Something nested in a well (a sub-list, a code box) sits on `bg-surface` with a
  `border-border-faint` stroke. Sections are `space-y-8` apart. A create form for a list opens in a
  dialog (D63), with the create button in the empty state or the section's heading.
- **The agent page and the agent form** use the same flat sections: the profile column (About,
  Autonomy, Permission rules, Memory, Usage, Ratings, also in the chat's profile dialog) is
  `ListSection`s with grouped lists and wells, "Delegate a task" is a `SettingsWell` form with "Run" in
  its footer, the work history a `ListGroup` of runs; each part of the full-page agent form is a
  `ListSection` with its fields in a `SettingsWell` (the one primary stays in `FormHeader`). Numbers
  (usage, ratings) are quiet stat rows: the label muted on the left, the value right in `tabular-nums`.
  Option tiles inside a well sit on `bg-surface` with a faint stroke; the chosen one gets the honey
  stroke, never a tinted fill.
- **Dashboard widgets** (D69, D70): flat sections on the content plane, never a `Card`: a
  `ListSection` heading (the widget's actions on its right) over a `ListGroup` of `ListRow`s, a
  `ListEmpty`, or a faint `bg-fill` well (limit meters, the cost table). Numbers are quiet stat rows
  (the value on the right in tabular numerals), not big tiles; a state is a chip, an error its red
  icon. Only a box that holds actions is a `card-quiet` (the decision card, "First steps"), and the
  Ask box is the chat composer's field. Lists show still bees: no drifting bee, no pulsing ring.
- **A person's profile, a Marketplace item, Support** follow the agent page: a flat header (avatar or
  item icon, name, a muted line, chips, the main action on the right), then `ListSection`s: facts
  are a grouped `dl` well (the term muted), steps and links are rows, a form (the problem report,
  an item's version and installation) is a `SettingsWell` with its actions in the footer. The
  profile card is the same, without inner hairlines.
- **The Inbox** (like an issue tracker's): a `ListGroup` of rows in the `ListRow` look (kind icon in
  `card-quiet-icon`, title, a "from: preview" line, time, unread dot, a `waiting` chip when it needs a
  decision) on the left; the detail pane on the right is flat (no box, a hairline on its left),
  sticks while the list scrolls and scrolls its own conversation; on a phone it is a full view with
  its header pinned on top. Decision content is the module's quiet card; empties are `ListEmpty`.
- **Version history** (the channel document): the versions are a `ListGroup` (the author's avatar, the time as
  meta, the selected one `bg-selected`); the diff is flat (counts as muted text, the lines in a `bg-fill` well,
  only the inserted / deleted lines keep their colours).

## First-run onboarding (D76)

The full-screen setup a person sees once after their first sign-in (`app/onboarding`), and the
project step alone when their org has no project left.

- **A brand moment, calm.** The `bg-honeycomb` plane of login and first run, no shell. A 56 px header
  with the logo and "Hive5" (Nunito), the progress in the middle (desktop) or on the right (phone):
  a short honey segment per counted step (`bg-accent` reached, the ink at 12 % ahead) and "Step 2 of
  5"; Welcome says "About two minutes", Done "All set". "Finish later" (ghost) sits at the right once
  the project step is behind.
- **One column, max 36 rem**, content from the top (not centred vertically). Each step: a Nunito
  title (`text-2xl`, `sm:text-3xl`, extra bold) and a muted 15 px lead, then the step's own content in
  the app's ordinary parts (`Field`, `Input`, grouped lists, `bg-fill` wells, quiet bee cards). The
  plush bee (`PlushArt`) appears only on Welcome and Done.
- **The footer is the only action row** (D63 in spirit): `[Back]` (ghost, arrow; the arrow alone on
  phones) at the left; `[Finish later]` (phone only), `[Skip for now]` (ghost, optional steps that are
  not done yet) and the primary at the right. The primary is a `size="lg"` submit of the step's form,
  so Enter works in every field; it says what happens ("Create project", "Use Online shop", "Add 2
  agents", "Invite") and is off until the step can go on. Done's two buttons ("Talk to <agent>"
  outline, "Go to the Dashboard" primary) are in the same footer, at the right (D78).
- **macOS:** the header carries `titlebar-pad`, so the logo starts after the traffic lights (D78).
- **Choices**: a project is a radio row in a grouped list (honey dot when picked, arrow keys move);
  an agent template is a bee card that toggles (`aria-pressed`), picked = a honey outline, never a
  fill; at most three, the rest dim.
- **Motion**: each step rises in with `motion-pop` (6 px and a fade, opacity only under reduced
  motion); the bee bobs (`PlushArt`). Focus moves to the new step's heading.
- No toasts for success inside the flow (they would cover the footer on phones); Done summarises
  what was set up and what was left for later.

## Empty states

- **Inside a list** (no items, nothing matches the filter): `<ListEmpty action={…}>` from `@/ui`:
  one sentence and at most one button, centred in the same faint well as the list (`bg-fill`, radius
  12), `font-sans`. Like a code editor's "No Automations Yet".
- **A brand moment** (the very first run of a section, a whole empty screen): `<EmptyState>` with
  the plush art and the Nunito title (D68). Use it sparingly; a filtered list that comes back empty
  is never a brand moment.

## Run pages

- The workflow and agent run pages follow "Page header": a flat header (the agent run keeps its live
  avatar), then one row of chips and muted meta under the title (status, version, where it runs, who
  started it, who pays). No band under the header: not for an error, not for a waiting decision.
- An error is text with a red icon next to the status chip (D15), never a red band or a tinted box.
- Steps are a grouped list (`ListGroup`): the agent's activity rows, the steps of a private workflow
  run (a status dot on the step's kind, the state as a chip), artifacts. A failed row keeps a neutral
  background; its icon is red and its short outcome is a danger chip.
- Gate, decision point, "review manually", human task and manual result boxes are `card-quiet` with a
  `card-quiet-icon`, decided like the chat cards: a chip (a pending gate is `waiting`), no fill.
- Logs, step input / output and the run context are a plain mono block on `bg-fill`.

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

One set of tokens in `styles.css`, used everywhere (D68). Durations: `--motion-instant` 50 ms,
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

- A pressed `Button` scales to 0.98 (not under reduced motion); a pressed clickable card to 0.995.

- Overlays use `usePresence(open)` from `@/ui` (it keeps the element mounted until its exit
  animation ends) plus a `motion-*` utility with `data-state`: `motion-fade` (backdrops,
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

- An agent's plush bee follows its state: idle breathes and blinks, thinking tilts its head, working
  and typing flutter a wing (typing also narrows the eyes), waiting leans in with a honey hand cue,
  done hops once.
- Only the avatar **in focus** moves (agent page header, run page, profile card: `AgentAvatar live`
  or `Avatar mood`; in chat, the agent of a reply that is still being written). Lists show a still bee
  and, at most, a status dot.
- It is drawn over the raster art with CSS: eyelids and a wing placed by each mascot's rig in
  `ui/mascots.ts`. Under `prefers-reduced-motion` nothing moves; the waiting cue stays as a still badge.

## Chat appearance (per person)

The conversation pane (DMs with people and agents, channels, threads) follows a chat app (D70).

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
- **Bubbles.** Radius 18, 8 / 14 px padding, no stroke, no shadow. Everyone else's bubble is the ink at
  ~6 %, mine a step stronger (~10 %, so lighter in the dark theme), right-aligned without avatar or name.
  Honey is for mentions, links, my reactions and selection, **never a bubble fill**; no state colours in
  bubbles. On a wallpaper bubbles are opaque paper. Up to 85 % of the row wide (the phone too).
- **Text.** Message prose is 15 px on a 23 px line (S 14 / 21, L 17 / 25; compact density takes 2 px off
  the line). Text size scales message text only, never the rest of the app.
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
- **Header.** A centred pill: the avatar (the profile) or #, the name and the status in small muted type;
  the name opens the channel's details dialog (D61), a 1:1 DM's profile or a group DM's members (D75).
  Notifications (the bell), Members (users icon and the count; channels and group DMs, D75), Search,
  "…" and the module buttons (the channel document) are quiet 28 px buttons on the right; "Plan" and the
  autonomy chip live in the composer bar (D82). On phones Members and Search move into the "…"; an empty
  "…" is not shown.
- **Composer.** One rounded field (radius 20, `min-h-control-field`, faint stroke, `bg-surface` a step
  lighter than the plane). "+" on the left opens the attach menu, which ends with the keyboard keys
  (Enter, Shift+Enter, @, /); there is no hint line under the field (screen readers get the keys with the
  field). The send button is round: honey with something to send, muted when empty; "Stop · Esc" while
  an agent works on my turn. Placeholders: "Message <name>…", "Write in #channel…".
  One composer everywhere (D87): in every conversation the field takes the whole width, two lines
  high, over a bar (D82, like a chat app Build): "+" on the left, then the controls (slot
  `chat.composer.tools`), then Send. Where agents answer (a channel, a DM with an agent, a group DM
  with an agent) the controls are "Plan" for the next message (a quiet rounded chip with ⇧Tab, honey
  tint when on, the keys hidden on touch screens), then on the right where the agents work as two
  quiet rounded 12 px chips, the repository ("Automatic") and my device ("Preferred device", with the
  Claude account it pays from when my devices use more than one, D85; the account only in the tooltip
  and the menu on a phone), the autonomy chip (keeps its word) and the agent's model as a muted label
  (hidden on a phone). A conversation of people only has the same bar with "+" and Send. The controls
  scroll sideways when they do not fit. There is no row above the field (no project line). A thread
  reply and an edited message keep the one-row field. The agent page's "Start a run" field is the same
  frame and bar (D84, D87): "Plan", "Wait for me", the repository and device chips, the level of this
  run, the model and the round Run button (Ctrl/⌘+Enter; press-and-hold for Full). The frame lives in
  `ui/ComposerField.tsx` (`ComposerFrame`, `ComposerSendButton`).
- **Working.** A reply being written shows a shimmering status word ("Working…" before the first word,
  "Drafting…" while the text streams; `text-shimmer`: a brighter band moves across the muted text in a
  2 s loop, plain muted text under reduced motion). The agent's bee in that row moves (see "The living
  mascot"); a grouped row without its avatar puts the small bee next to the word. The typing line uses
  the same shimmer.
- **Work blocks** (an agent's steps under its reply) are quiet cards: the faint stroke, radius 12,
  13 px, no shadow; the summary line folds the steps.
- **Cards under a message** share that look through one class, `card-quiet` (faint stroke, radius 12,
  no fill, no shadow): approvals, the plan, limit pauses, the chain brake, the flow budget, proposals,
  workflow gates, choice questions, the feedback form, review lines, "did not start on your account"
  and the one-line outcome of a decided card. A leading icon sits in `card-quiet-icon` (32 px tile,
  the faint fill, a muted 16 px icon). Pending and decided differ by chips and text (a "Waiting for
  you" chip and buttons vs a one-line outcome with its icon), never by a fill; wells inside the card
  (a plan, tool input) use `bg-fill`. The same quiet card holds the pieces around the conversation:
  the agent setup checklist pinned at the top of a new agent's DM (its steps are `ListRow`s, each state
  a check icon), the imported-conversation bar in the composer's place, the "waiting for a device" /
  "no device" notice (`DeviceWaitNotice`, also on run pages, workflow steps and automations) and
  "Add a device" on the Dashboard (its three ways are `bg-fill` wells).
- **Empty conversation.** The intro stays: a big avatar (an agent's bee) or #, the name, one line;
  a brand-new conversation gets the plush welcome.
- Wallpapers stay faint enough that `subtle` text keeps ≥4.5:1 on their darkest pixel in both themes; check
  that before making one stronger.
- **No composer** (an archived channel or tab, a public channel I only browse): the same quiet inline bar as
  the imported conversation (`ConversationStateBar`): an icon tile, one line of text, compact actions on the right.

## Sounds

- Eight short event sounds, all synthesized in `lib/sounds.ts` (no audio files), normalized to the same
  short-term loudness: sent (tick), mention (bzz + bell), DM (soft bzz), decision (double bzz),
  approval granted (two bells), run finished (honey drop), run failed (low buzz), handoff accepted
  (two notes).
- Each has its own switch in Settings → Notifications → Sounds, under one master switch and volume.
- They never play for what is on screen, at most once per 3 s across tabs (the "sent" tick has its own
  short gap), and only after the first user gesture (autoplay policy).
- "On screen" means the same path **and** the same DM tab (`?c=`): a message in another tab of the
  open conversation still rings and still reaches the Notice Island (`lib/links.ts`).

## Notice Island

- What needs me while I'm elsewhere (mentions, DMs and agent replies, thread replies, approvals and
  other decisions, choice cards addressed to me, handoff requests) goes to the **Notice Island**
  (`app/notice-island`), not to a toast. Toasts stay for every other app message (saved, failed…).
- Desktop / browser md+: a dark chrome pill (`bg-sidebar`, 40 px, the one clickable pill) hanging
  just **under** the top bar, centred on the window. It never covers the bar, so the DM tabs in the
  bar's `center` slot stay usable. Phones: the same pill as a full-width banner at the top.
- Hover (after a short settle), click or ⌥⌘N opens it into a card on `bg-surface`; actions come from
  modules through `notice.avatar` / `notice.actions` and reuse the real components (ApprovalCard with
  hold-to-confirm, ChoiceCard), drawn `bare`: no card inside the card. "Open" goes to the source.
- Several notices queue: a count on the pill, ←/→ and arrows in the card. A waiting decision keeps the
  stage; plain messages queue behind it. Messages leave 8 s after being shown (never while hovered,
  focused or in a hidden window); decisions stay until resolved or put off with "Later".
- Esc collapses and returns focus; each arrival is announced once (polite). Motion: the pill drops
  out of the title bar, the card unrolls downward and rolls back up on collapse, the pill rises away
  when the last notice leaves; reduced motion: a plain fade.

## Forms: one pattern (D63)

Every create / edit form puts the same actions in the same places.

**Full-page forms** (new / edit agent, new / edit automation, knowledge document, marketplace item,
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

**Dialog forms** use the `Dialog` footer: `[Cancel]` (ghost) `[Primary]`, right-aligned. A
secondary or destructive action that belongs to the dialog (Archive, "All settings") sits at the
far left of the footer (`mr-auto`), apart from the pair. A stepped dialog's "Back" is ghost too.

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
