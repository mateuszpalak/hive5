# Web module: `chat`

- Trasy: `/chat` (ostatnia/ domyślna rozmowa), `/chat/$channelId?thread=&message=` (wątek w panelu, podświetlenie wiadomości).
- Sidebar: „Kanały” (filtrowane bieżącym projektem) i „Wiadomości” (DM-y z obecnością i licznikami).
- `ChatRealtime` (Background): synchronizacja cache z WS (`chat.*`), liczniki nieprzeczytanych,
  oznaczanie przeczytania widocznej rozmowy, badge przez `platform.setBadge`; `ChatDialogs` — dialogi
  tworzenia/przeglądania kanałów i nowej wiadomości.
- Komponenty: `MessageList` (doładowywanie starszych, przyklejanie do dołu, separator „Nowe”),
  `MessageItem` (markdown, reakcje, akcje, edycja inline, streaming agenta), `Composer`
  (autouzupełnianie @wzmianek, Enter/Shift+Enter, wskaźnik pisania, szkice), `ThreadPanel`.
- Dialogi: kanał (nowy / przeglądaj / ustawienia i członkowie), nowa wiadomość, „Utwórz zadanie z rozmowy”,
  „Zapisz do wiedzy”, wyszukiwanie.
- Testy: `*.test.ts(x)` obok kodu (happy-dom).
