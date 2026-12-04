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
  ~4.5 % over `bg`), in dark mode it stays near-black; there is no border between it and the content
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
  `bg-sidebar`. On phones the top bar, the bottom tab bar and the drawer use the same tone.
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
- **One left edge**: the header, `NavTabs`, `SectionToolbar` and the content share the content's max
  width (`width`: `narrow` 3xl, `medium` 5xl, `wide` 6xl by default, `full`; `PAGE_WIDTH` in
  `ui/page-width.ts`), with the side padding inside it (`mx-auto max-w-* px-4 sm:px-6`, like the
  content's `mx-auto max-w-* p-4 sm:p-6`). So the title, the first tab, the search field and the list
  start at the same x. A page whose content is narrower passes the same `width` to all of them.
- **Tabs** (`NavTabs`, D59) sit flush under the header: underline tabs on the content plane, 13 px
  labels, 20 px apart with no side padding (the first label starts at the title's edge), a hairline
  at the content width, honey underline on the selected tab, a quiet counter (`CountBadge
  tone="quiet"`). Pill tabs and filters are a later PR of D68.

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
| `--control-lg` (`h-control-lg`) | 32 px | 48 px | the screen's main action, underline tab bars |
| `--control-field` (`min-h-control-field`) | 44 px | 48 px | the big input boxes: the chat composer, the command palette |

- `Button` (`sm` / `md` / `lg`, `icon-sm` / `icon`), `Input` / `Select` (`controlSize`) and `Tabs` /
  `NavTabs` (underline = lg on a mouse and md on touch, pill = md) already follow it. Don't set
  `h-7` / `h-8` / `h-9` on them; pick a size. Icons in controls are 14 to 16 px (`size-3.5` / `size-4`).
- The touch values come from the tokens themselves (a `pointer: coarse` media query in `styles.css`),
  so a component needs no `pointer-coarse:` override to stay tappable.
- Menu rows are 32 px (40 on touch).
- Pills (`rounded-full`) are for non-clickable labels; clickable chips use `h-control-sm`. (A later
  PR of D68 revisits pill filters and tabs.)

## The search and filter row of a list view

Every list view under a section's tab bar (`NavTabs`, D59) has the same row for search, filters and
actions: `<SectionToolbar>` from `@/ui` (`ui/SectionToolbar.tsx`). Don't build a search field by hand.

- **Place:** directly under the tabs, a full-width band on the content plane (`bg-bg/95`, no border
  of its own, `py-3`). It is `sticky top-0`, so it stays visible while the list scrolls on every
  screen; a screen whose list scrolls in its own box puts the toolbar above that box. The row's max
  width matches the list below it and the page header (`width`: `narrow` 3xl, `medium` 5xl, `wide`
  6xl by default, `full`), with `px-4 sm:px-6` inside it (see "Page header").
- **Search on the left:** `search={{ value, onChange, placeholder, label, hint? }}` renders
  `SearchField`: `h-control-sm` (24 px, 40 on touch), a magnifier, the placeholder **"Search
  &lt;things&gt;…"** (`Search agents…`, PL `Szukaj agentów…`), a clear button while there is text, and
  Esc clears it (a second Esc on the empty field goes on to the dialog or page). A longer explanation
  of what the search looks at goes into `hint` (the tooltip), not the placeholder. It is 20 rem wide
  at most on sm+ and takes the row on a phone.
- **Filters after it, actions on the right:** `filters` (`Select controlSize="sm"`, pill `Tabs`, a
  search mode) and `actions` (`Button size="sm"` / `icon-sm`, a "…" `Menu`, a result count).
  Everything is `h-control-sm` (24 px, 40 on touch) and wraps at narrow widths; nothing scrolls sideways.
- **A second row:** `below` for active filter chips or a note about the search; it disappears when
  it renders nothing.
- The view keeps its own behaviour: what the text filters, the debounce, the URL params (`?q=`,
  `?mode=`). The toolbar only reports the text. A view that only filters (no search) leaves out
  `search`.
- The page header keeps the screen's main action ("New agent"); the toolbar holds the list's own
  actions ("New group", layout "…").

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
  or `Avatar mood`). Lists show a still bee and, at most, a status dot.
- It is drawn over the raster art with CSS: eyelids and a wing placed by each mascot's rig in
  `ui/mascots.ts`. Under `prefers-reduced-motion` nothing moves; the waiting cue stays as a still badge.

## Chat appearance (per person)

- Settings → Appearance (and "Conversation appearance" in the conversation's details dialog) set the layout (Flat / Bubbles),
  text size (S / M / L), density and wallpaper. Stored in `UserSettings.chatAppearance`, read with
  `chatAppearanceOf()`; it changes only what this person sees, on every device.
- `MessageList` puts the choice on its box as `data-chat-*`; `MessageItem` marks its parts
  (`data-chat-part="avatar|content|header|bubble|tools"`, `data-mine`, `data-grouped`). The look lives in
  `modules/chat/appearance/appearance.css`, so new message parts get it for free: put text in the bubble,
  cards (choices, approvals, work block, guest notes, attachments, reactions) under it.
- Text size scales message text only, never the rest of the app. My bubbles are honey (`accent-soft`),
  everyone else's are neutral paper; no state colours in bubbles.
- Wallpapers stay faint enough that `subtle` text keeps ≥4.5:1 on their darkest pixel in both themes; check
  that before making one stronger.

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

**Settings cards** (profile, integrations, egress policy, repositories) keep their actions in the
card's footer row, right-aligned: `[Undo / Reset / Cancel]` (ghost) `[other]` (outline)
`[Save]` (primary); a destructive one (Disconnect) at the far left of that row.

**Shortcuts**: ⌘/Ctrl+S saves the knowledge document, the workflow and the channel document;
⌘/Ctrl+Enter submits the agent run prompt and a task comment. They are **not** written on the
form (no "Ctrl+S" hints, no shortcut in a placeholder): they are listed in the shortcuts help
(⌘/) and shown in the primary button's tooltip with `shortcutTooltip(label, 'mod+s')`, which
says ⌘ on macOS and Ctrl elsewhere.

Editors that are tools rather than forms (the workflow graph editor, the channel document) keep
their own toolbar, but follow the same rules: Save is the rightmost primary, leaving with unsaved
changes asks first, shortcuts live in tooltips.
