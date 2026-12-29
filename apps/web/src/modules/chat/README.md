# Web module: `chat`

- Routes: `/chat` (the last / default conversation), `/chat/$channelId?thread=&message=` (thread in the panel, message highlight).
- PLQ-407: tabs in private messages (`components/ConversationTabs.tsx`, `?c=<tab>`): "Main" + separate conversations, "+" (⌘⌥T), close (⌘⌥W), switching ⌘⌥1–9, rename with a double click, a ⋯ menu with closed and archived tabs. The last opened tab of a DM is remembered locally.
- PLQ-464: channel options (`panel/ChannelOptions.tsx`) in the "Channel settings" dialog (D61: no right sidebar; opened from the channel name or the header's "…" menu): the channel's settings (name, topic, project, temporary channel) and leaving and archiving (with confirmation). Since D75 it no longer repeats notifications (the bell), members (the Members button) or the conversation appearance (Settings → Appearance); since D78 it has nothing else: the autonomy level is the header's chip, the chain brake Settings → Autonomy and approvals → Autonomy and brake, and the channel's "Replies without an @mention" and "Default board" have no UI (the `channel.options` slot is gone).
- D75: the header has a **Members** button (users icon and the count, tooltip "Members") next to the bell and Search, for channels and group DMs; it opens the Members dialog (`panel/ConversationMembers.tsx`): the list, adding and removing in channels, a read-only list with the D14 / D11 notes in a group DM. A 1:1 DM has no Members button (nobody can be added, D14); its name and avatar open the other side's profile. On phones Search moves into the "…" menu; Members stays in the header (D123).
- PLQ-465 / D75: private conversations have no details dialog any more (`panel/DmOptions.tsx` is gone). Where its parts live: notifications: the bell; members: the Members button (group DM); conversation tabs: the tab bar (new, close, archive, and its "⋯" for closed and archived tabs); an imported Claude Code conversation: the bar above the composer ("Continue in Hive5") and the line after it; "Hand off…": the header's "…" (DM with an agent, D123); agent reply style: Settings → Profile; appearance: Settings → Appearance; leaving a group conversation: the header's "…" ("Leave the conversation", confirmed, `panel/LeaveConversation.tsx`).
- "…" menus list each action once (`header-menu.tsx`, `components/message-menu.tsx`, `menus.test.tsx`): an action that has its own button on screen is not repeated in the menu next to it. Header: "Channel settings" (channels), "Leave the conversation" (group DM) and, on phones only (the buttons are hidden there), "Members", "Search messages" and "Hand off…" (DM with an agent). A menu with nothing in it (a 1:1 DM with a person on a wide screen) is not shown. Message: the hover toolbar has "Reply in thread", so its "…" leaves it out; the touch actions sheet has no toolbar and holds "Copy text", "Reply in thread" and the rest in the same order.
- Sidebar: "People", "Channels" (filtered by the current project) and "Messages" (DMs with presence and counters).
- PLQ-498: `/chat/people` (`people/`): every org member (from `GET /api/orgs/:orgId/members`, without me) and agent (chat directory) in two groups, online / working first, then by name; search by name, e-mail / @handle and title. A row opens the profile dialog (`ChatProfileDialog`), "Message" opens the existing DM or creates one (`useOpenDm`, shared with "New message"). Alone in the org: an invite button for admins (`InviteDialog` from `@/shell`), a hint for members. People and agents are org-wide, like DMs; the project filter applies only to channels.
- PLQ-635 (`palette.tsx`): the chat's part of the ⌘K palette moved here from the shell (`paletteSources`: channels, DMs, agents, message hits, "Mark as read" / "Next unread" for the open conversation, the people of ⇧⌘K), Alt+↑/↓ and Esc "mark as read" (`ChatShortcuts`) and the activity heartbeat (`ActivityHeartbeat`), both in the Background. `useChatChannels` / `useChatDirectory` are provided to the shell and other modules (`WebModule.provides`: the palette's search chips, the Dashboard's "First steps").
- `ChatRealtime` (Background): cache sync from WS (`chat.*`), unread counters,
  marking the visible conversation as read, the badge through `platform.setBadge`; `ChatDialogs`: the dialogs
  for creating/browsing channels and a new message.
- Components: `MessageList` (loading older messages, sticking to the bottom, the "New" separator),
  `MessageItem` (markdown, reactions, actions, inline editing, agent streaming), `Composer`
  (@mention autocomplete, Enter/Shift+Enter, typing indicator, drafts), `ThreadPanel`.
- Attachments (`attachments/`): paperclip, pasting screenshots (name "Pasted image …"),
  dragging files onto the composer or the whole conversation; upload right away (XHR with progress), limits from
  `/api/chat/attachments/config`, removal before sending, sending only after the upload finishes,
  a message may contain only files. In messages: image tiles (thumbnails), a lightbox
  (←/→, swipe, Esc, download/original), audio/video players, file cards.
  Desktop (bearer token) loads images as `blob:` (`useAttachmentSrc` from `@/shell`, shared with `files`), and downloads/opens through
  signed links in the system browser. Search results show files (matches
  highlighted).
- Dialogs: channel (new / browse / settings and members), new message, "Create task from conversation",
  "Save to knowledge", search.
- Composer tokens (PLQ-431): other modules put "tokens" into the conversation composer through
  `composerTokens` from `@/shell` (e.g. comments on lines of an agent's diff): the composer shows them as
  chips with ×, on send it appends their text to the message and passes the sent message id to `onSent`.
- Tests: `*.test.ts(x)` next to the code (happy-dom).

## v3 (PLAN §15.1 p.2, p.5, p.6)
- **Reminders** (`reminders/`): "Remind me later" in the message menu → `ReminderDialog`
  (presets in the browser's time zone sent as `{preset, timeZone}`, custom date, note),
  the panel `/chat/reminders` (To do / Scheduled / Done, snoozing, done, deleting),
  a "Reminders" item with the count of due ones in the Channels section. Realtime: `reminder.changed`,
  `reminder.fired`.
- **Temporary channels** (`ttl.ts`, `components/TtlCountdown.tsx`, `dialogs/TtlField.tsx`): a toggle
  when creating a channel and in the settings, an "Archiving in …" counter with "Extend" in the header, the archiving
  reason and "Restore channel" in the footer of an archived channel.
- **Quiet notifications**: a bell in the header (`components/NotificationMenu.tsx`) and a field in
  the channel settings, following/muting a thread (`components/ThreadFollowMenu.tsx`),
  "Also send to channel" under the thread reply field. The activity heartbeat (`POST
  /api/chat/activity`) and holding back native notifications are done by the shell (`lib/activity.ts`).
- D123: the header shows Members (channels, group DMs) and the notification bell next to Search (any conversation the user is a member of); the bell opens the notification levels and its icon shows the current one. The "…" keeps Channel details, "Hand off…", Search on phones and "Leave the conversation".
