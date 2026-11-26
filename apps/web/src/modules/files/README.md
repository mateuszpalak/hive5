# Web module: `files`

Trasa `/files` („Pliki”, nawigacja order 55): wszystkie załączniki z kanałów i rozmów, do których
użytkownik ma dostęp (`GET /api/chat/attachments`) — wyszukiwanie po nazwie i treści, filtr typu
(obrazy / dokumenty / multimedia / inne), stronicowanie „Pokaż więcej”, podgląd obrazów, pobieranie,
„Pokaż w rozmowie” (`/chat/$channelId?message=&thread=`). Odświeża się na `chat.message.created`
(z plikami) i `chat.message.deleted`. Desktop: obrazy jako `blob:` z tokenem, pobieranie przez
podpisane linki.
