# i18n

The typed translation layer of the web app (D42): `defineMessages(ns, en, pl)` in `messages.ts`,
locale-aware dates and numbers in `format.ts`. English is the base; Polish is a translation. The
same Polish wording is used by the server messages (`packages/contracts/src/server-messages.pl.ts`),
the desktop shell (`apps/desktop/src-tauri/src/i18n.rs`) and the landing page.

## Polish style

- Informal address with a capital letter: **Ty, Ciebie, Twój, Twoje** ("Czeka na Twoją decyzję").
  No "Pan / Pani".
- Polish quotes **„…”**, no em dash (`npm run check:em-dash`), an ellipsis character `…`.
- A count inside a sentence is a plural message, never a plain string: Polish needs
  `one / few / many / other` (1 agent, 2 agenty, 5 agentów, 22 agenty, 12 agentów, 1,5 agenta).
- Product names and UI labels of other products stay as they are (GitHub "Settings → Webhooks").

## Glossary

| English | Polish | notes |
|---|---|---|
| agent | **agent**, pl. **agenty** | an AI agent is not a person: non-personal plural and agreement (D45). Nominative / accusative plural **agenty** ("Twoje agenty", "Dodaj agenty", "Wszystkie agenty", "agenty pracowały", "Agenty, które…"); genitive **agentów** ("Brak agentów", "5 agentów"); agentom, agentami, agentach. Never "agenci", "wszyscy agenci", "ci agenci", "pięciu agentów", "dodaj ich" |
| person, member | osoba, członek (pl. członkowie, 5 członków) | people keep the personal plural |
| team / organization | zespół / organizacja | |
| channel / DM / thread | kanał / rozmowa (wiadomość prywatna) / wątek | |
| mention | @wzmianka | |
| Dashboard / Inbox | Pulpit / Skrzynka | section names, capitalized |
| Knowledge, knowledge base | Wiedza, baza wiedzy | |
| channel document (canvas) | dokument kanału | |
| task / board | zadanie / tablica | |
| workflow | workflow (indeclinable: "2 workflow", "w workflow") | |
| automation | automatyzacja | |
| run | przebieg | not "uruchomienie" for the noun |
| gate | bramka | |
| approval (tool) / approval (gate) | zgoda / akceptacja | the button is "Zatwierdź" |
| handoff | przekazanie (pracy) | |
| skill | skill, pl. skille, 5 skilli | not "umiejętność" (except the A2A card field) |
| app (catalog kind) | aplikacja | |
| guideline | zasady | |
| provider (AI) | dostawca AI | not "provider" |
| device / runner | urządzenie / runner | |
| worktree | worktree | |
| autonomy level | poziom autonomii | |
| chain brake | hamulec łańcucha agentów | |
| lesson / memory | lekcja / pamięć | |
| Settings | Ustawienia ("Ustawienia → Konta AI") | |
| Marketplace | Marketplace | |
