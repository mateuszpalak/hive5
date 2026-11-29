# Web module: `chat`

- Trasy: `/chat` (ostatnia/ domyślna rozmowa), `/chat/$channelId?thread=&message=` (wątek w panelu, podświetlenie wiadomości).
- PLQ-407: karty w wiadomościach prywatnych (`components/ConversationTabs.tsx`, `?c=<karta>`): „Główna” + osobne rozmowy, „+” (⌘⌥T), zamknięcie (⌘⌥W), przełączanie ⌘⌥1–9, zmiana nazwy dwuklikiem, menu ⋯ z zamkniętymi i archiwalnymi kartami. Ostatnio otwarta karta DM-a jest zapamiętywana lokalnie.
- PLQ-464: opcje kanału w prawym sidebarze (`panel/ChannelOptions.tsx`, `ChatRightPanel options`, tytuł „Szczegóły kanału”): powiadomienia, członkowie, ustawienia kanału (nazwa, temat, projekt, kanał tymczasowy), odpowiedzi bez @wzmianki, sekcje innych modułów przez slot `channel.options` (poziom autonomii), gdzie pracują agenci, wygląd rozmowy, opuszczenie i archiwizacja (z potwierdzeniem). Klik w nazwę kanału w nagłówku otwiera panel.
- PLQ-465: to samo dla rozmów prywatnych (`panel/DmOptions.tsx`, „Szczegóły rozmowy”): zleć wykonanie (DM z agentem), import z Claude Code (tylko podgląd / „Kontynuuj w Hive5”), powiadomienia, członkowie bez dodawania (D14: goście odpowiadają na jedną wiadomość; D11: treść widzą tylko członkowie), karty rozmowy (nowa, zamknij, archiwizuj, zamknięte i archiwalne), styl odpowiedzi agentów, gdzie pracuje agent, wygląd rozmowy, opuszczenie rozmowy grupowej (z potwierdzeniem). Menu „⋯” w nagłówku rozmowy już nie istnieje; „⋯” paska kart zostaje.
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
- Tokeny kompozytora (PLQ-431): inne moduły wkładają do kompozytora rozmowy „tokeny” przez
  `composerTokens` z `@/shell` (np. komentarze do linii diffu agenta) — kompozytor pokazuje je jako
  chipy z ×, przy wysyłce dokleja ich tekst do wiadomości i podaje `onSent` id wysłanej wiadomości.
- Testy: `*.test.ts(x)` obok kodu (happy-dom).

## v3 (PLAN §15.1 p.2, p.5, p.6)
- **Przypomnienia** (`reminders/`): „Przypomnij mi później” w menu wiadomości → `ReminderDialog`
  (presety w strefie czasowej przeglądarki wysyłane jako `{preset, timeZone}`, własna data, notatka),
  panel `/chat/reminders` (Do załatwienia / Zaplanowane / Zakończone, odkładanie, zrobione, usuwanie),
  pozycja „Przypomnienia” z licznikiem zaległych w sekcji Kanały. Realtime: `reminder.changed`,
  `reminder.fired`.
- **Kanały tymczasowe** (`ttl.ts`, `components/TtlCountdown.tsx`, `dialogs/TtlField.tsx`): przełącznik
  w tworzeniu kanału i ustawieniach, licznik „Archiwizacja za …” z „Przedłuż” w nagłówku, przyczyna
  archiwizacji i „Przywróć kanał” w stopce zarchiwizowanego kanału.
- **Ciche powiadomienia**: dzwonek w nagłówku (`components/NotificationMenu.tsx`) i pole w
  ustawieniach kanału, obserwowanie/wyciszanie wątku (`components/ThreadFollowMenu.tsx`),
  „Wyślij też na kanał” pod polem odpowiedzi w wątku. Heartbeat aktywności (`POST
  /api/chat/activity`) i wstrzymywanie natywnych powiadomień robi powłoka (`lib/activity.ts`).
