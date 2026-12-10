import { defineMessages } from '@/lib/i18n';

/**
 * D77: the release notes, one block of keys per version (`<version>.title`, `<version>.summary`,
 * `<version>.h.<id>.title` / `.body`, `<version>.d.<n>`), in English and Polish. `releases.ts`
 * says which keys a version uses. Short, user-facing, no em dash; Polish follows the glossary in
 * `lib/i18n/README.md` (agenty, Pulpit, Skrzynka, workflow).
 */
export const releaseMessages = defineMessages(
  'releases',
  {
    '0.1.0.title': 'A calmer Hive5',
    '0.1.0.summary': 'A new look across the whole app, a friendlier chat and a few changes that make teamwork easier.',
    '0.1.0.h.design.title': 'A calmer design everywhere',
    '0.1.0.h.design.body': 'Denser, flat screens in the system font, with pill tabs and grouped lists, in light and dark.',
    '0.1.0.h.chat.title': 'Chat bubbles and a new composer',
    '0.1.0.h.chat.body': 'Conversations sit in a readable column with bubbles, and you write in one rounded field.',
    '0.1.0.h.pins.title': 'Pin your agents',
    '0.1.0.h.pins.body': 'Pin agents to the top of the chat sidebar and see the last message of every conversation.',
    '0.1.0.h.marketplace.title': 'Everyone installs from the Marketplace',
    '0.1.0.h.marketplace.body': 'Members install and update agents, skills and workflows themselves, not only admins.',
    '0.1.0.h.members.title': 'A Members button in chat',
    '0.1.0.h.members.body': 'See who is in a channel or group conversation, and add people to a channel, right from its header.',
    '0.1.0.d.1': 'Dashboard, Inbox, Tasks, Workflows, Automations, Knowledge and the run pages follow the new design.',
    '0.1.0.d.2': 'Settings are flat sections, each with one row of actions.',
    '0.1.0.d.3': 'If your chat still had the old flat layout, it switches to bubbles once. Pick Flat again in Settings → Appearance.',
    '0.1.0.d.4': 'Agents without a picture of their own get one of six plush bees.',
    '0.1.0.d.5': 'The agent page follows the project chosen in the top bar.',
    '0.1.0.d.6': 'Direct messages no longer have a details dialog: notifications, members and appearance each have their own place.',
    '0.1.0.d.7': 'On a phone, the bottom bar hides while the keyboard is open.',
    '0.1.0.d.8': 'The hive5.run website now looks like the app.',
    '0.1.0.d.9': 'This screen: what changed, shown once after each update. Find it again in Support.',
  },
  {
    '0.1.0.title': 'Spokojniejszy Hive5',
    '0.1.0.summary': 'Nowy wygląd całej aplikacji, przyjaźniejszy czat i kilka zmian, które ułatwiają pracę w zespole.',
    '0.1.0.h.design.title': 'Spokojniejszy wygląd wszędzie',
    '0.1.0.h.design.body': 'Gęstsze, płaskie ekrany w systemowej czcionce, z zakładkami w kształcie pigułek i listami w grupach, w jasnym i ciemnym motywie.',
    '0.1.0.h.chat.title': 'Dymki w czacie i nowe pole wiadomości',
    '0.1.0.h.chat.body': 'Rozmowa ma czytelną kolumnę z dymkami, a piszesz w jednym zaokrąglonym polu.',
    '0.1.0.h.pins.title': 'Przypnij swoje agenty',
    '0.1.0.h.pins.body': 'Przypnij agenty na górze paska bocznego czatu i zobacz ostatnią wiadomość każdej rozmowy.',
    '0.1.0.h.marketplace.title': 'Każdy instaluje z Marketplace',
    '0.1.0.h.marketplace.body': 'Członkowie zespołu sami instalują i aktualizują agenty, skille i workflow, nie tylko administratorzy.',
    '0.1.0.h.members.title': 'Przycisk Członkowie w czacie',
    '0.1.0.h.members.body': 'Zobacz, kto jest w kanale lub rozmowie grupowej, i dodaj osoby do kanału prosto z nagłówka.',
    '0.1.0.d.1': 'Pulpit, Skrzynka, Zadania, Workflow, Automatyzacje, Wiedza i strony przebiegów mają nowy wygląd.',
    '0.1.0.d.2': 'Ustawienia to płaskie sekcje, każda z jednym rzędem przycisków.',
    '0.1.0.d.3': 'Jeśli Twój czat miał jeszcze stary płaski układ, raz przełączy się na dymki. Płaski układ wybierzesz ponownie w Ustawienia → Wygląd.',
    '0.1.0.d.4': 'Agenty bez własnego obrazka dostają jedną z sześciu pluszowych pszczółek.',
    '0.1.0.d.5': 'Strona agenta podąża za projektem wybranym na górnym pasku.',
    '0.1.0.d.6': 'Rozmowy prywatne nie mają już okna szczegółów: powiadomienia, członkowie i wygląd mają swoje własne miejsca.',
    '0.1.0.d.7': 'Na telefonie dolny pasek chowa się, gdy klawiatura jest otwarta.',
    '0.1.0.d.8': 'Strona hive5.run wygląda teraz jak aplikacja.',
    '0.1.0.d.9': 'Ten ekran: co się zmieniło, pokazywany raz po każdej aktualizacji. Znajdziesz go ponownie w sekcji Support.',
  },
);

export type ReleaseMessageKey = keyof typeof releaseMessages.catalogs.en;
