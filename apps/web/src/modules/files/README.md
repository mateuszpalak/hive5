# Web module: `files`

Route `/files` ("Files", navigation order 55): all attachments from the channels and conversations the
user has access to (`GET /api/chat/attachments`): search by name and content, a type filter
(images / documents / media / other), "Show more" paging, a grid of tiles (image thumbnail or the extension),
and a details inspector for the picked file (`FileInspector`: preview, from, sent, size, dimensions, type,
download, "Show in conversation" `/chat/$channelId?message=&thread=`, open original); beside the grid from
1280 px, a dialog below that (design v2, PLQ-702). It refreshes on `chat.message.created`
(with files) and `chat.message.deleted`. Desktop: images as `blob:` with the token, downloads through
signed links (`useAttachmentSrc`, `downloadAttachment`, `openAttachment` from `@/shell`, shared with `chat`).
