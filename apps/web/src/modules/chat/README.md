# Web module: `chat`

- Trasy: `/chat` (ostatnia/ domyślna rozmowa), `/chat/$channelId?thread=&message=` (wątek w panelu, podświetlenie wiadomości).
- Sidebar: „Kanały” (filtrowane bieżącym projektem) i „Wiadomości” (DM-y z obecnością i licznikami).
- `ChatRealtime` (Background): synchronizacja cache z WS (`chat.*`), liczniki nieprzeczytanych,
  oznaczanie przeczytania widocznej rozmowy, badge przez `platform.setBadge`; `ChatDialogs` — dialogi
  tworzenia/przeglądania kanałów i nowej wiadomości.
- Komponenty: `MessageList` (doładowywanie starszych, przyklejanie do dołu, separator „Nowe”),
  `MessageItem` (markdown, reakcje, akcje, edycja inline, streaming agenta), `Composer`
  (autouzupełnianie @wzmianek, Enter/Shift+Enter, wskaźnik pisania, szkice), `ThreadPanel`.
- Załączniki (`attachments/`): spinacz, wklejanie zrzutów ekranu (nazwa „Wklejony obraz …”),
  przeciąganie plików na kompozytor lub całą rozmowę; upload od razu (XHR z postępem), limity z
  `/api/chat/attachments/config`, usuwanie przed wysłaniem, wysyłka dopiero po zakończeniu uploadu,
  wiadomość może zawierać same pliki. W wiadomościach: kafelki obrazów (miniatury), lightbox
  (←/→, przesunięcie palcem, Esc, pobierz/oryginał), odtwarzacze audio/wideo, karty plików.
  Desktop (token bearer) ładuje obrazy jako `blob:` (`useAttachmentSrc`), a pobiera/otwiera przez
  podpisane linki w przeglądarce systemowej. Wyniki wyszukiwania pokazują pliki (dopasowane
  podświetlone).
- Dialogi: kanał (nowy / przeglądaj / ustawienia i członkowie), nowa wiadomość, „Utwórz zadanie z rozmowy”,
  „Zapisz do wiedzy”, wyszukiwanie.
- Testy: `*.test.ts(x)` obok kodu (happy-dom).
