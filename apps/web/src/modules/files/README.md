# Web module: `files`

Route `/files` ("Files", navigation order 55): all attachments from the channels and conversations the
user has access to (`GET /api/chat/attachments`): search by name and content, a type filter
(images / documents / media / other), "Show more" paging, image preview, download,
"Show in conversation" (`/chat/$channelId?message=&thread=`). It refreshes on `chat.message.created`
(with files) and `chat.message.deleted`. Desktop: images as `blob:` with the token, downloads through
signed links.
