# Web module: `chat`

- Routes: `/chat` (the last / default conversation), `/chat/$channelId?thread=&message=` (thread in the panel, message highlight).
- PLQ-407: tabs in private messages (`components/ConversationTabs.tsx`, `?c=<tab>`): "Main" + separate conversations, "+" (⌘⌥T), close (⌘⌥W), switching ⌘⌥1–9, rename with a double click, a ⋯ menu with closed and archived tabs. The last opened tab of a DM is remembered locally.
- PLQ-464: channel options (`panel/ChannelOptions.tsx`) in the "Channel details" dialog (D61: no right sidebar; opened from the channel name or the header's "…" menu): notifications, members, channel settings (name, topic, project, temporary channel), replies without an @mention, sections from other modules through the `channel.options` slot (autonomy level), where agents work, conversation appearance, leaving and archiving (with confirmation). Clicking the channel name in the header opens the dialog.
- PLQ-465: the same for private conversations (`panel/DmOptions.tsx`, "Conversation details"): hand off (DM with an agent), import from Claude Code (view only / "Continue in Hive5"), notifications, members without adding (D14: guests answer one message; D11: only members see the content), conversation tabs (new, close, archive, closed and archived), agent reply style, where the agent works, conversation appearance, leaving a group conversation (with confirmation). The "⋯" menu in the conversation header no longer exists; the "⋯" of the tab bar stays.
- "…" menus list each action once (`header-menu.tsx`, `components/message-menu.tsx`, `menus.test.tsx`): an action that has its own button on screen is not repeated in the menu next to it. Header: "Channel details" / "Conversation details", "Hand off…" (DM with an agent) and, on phones only (the Search button is hidden there), "Search messages". Message: the hover toolbar has "Reply in thread", so its "…" leaves it out; the touch actions sheet has no toolbar and holds "Copy text", "Reply in thread" and the rest in the same order.
- Sidebar: "People", "Channels" (filtered by the current project) and "Messages" (DMs with presence and counters).
- PLQ-498: `/chat/people` (`people/`): every org member (from `GET /api/orgs/:orgId/members`, without me) and agent (chat directory) in two groups, online / working first, then by name; search by name, e-mail / @handle and title. A row opens the profile dialog (`ChatProfileDialog`), "Message" opens the existing DM or creates one (`useOpenDm`, shared with "New message"). Alone in the org: an invite button for admins (`InviteDialog` from `@/shell`), a hint for members. People and agents are org-wide, like DMs; the project filter applies only to channels.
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
  Desktop (bearer token) loads images as `blob:` (`useAttachmentSrc`), and downloads/opens through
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
