import { defineMessages } from '@/lib/i18n';

export const companionMessages = defineMessages(
  'app.companion',
  {
    defaultName: 'Guide',
    open: 'Open {name}',
    news: '{name} has something for you',
    hide: 'Hide',
    moveHint: 'Drag to move. With the keyboard: arrow keys, Shift for bigger steps.',
  },
  {
    defaultName: 'Przewodnik',
    open: 'Otwórz: {name}',
    news: '{name} ma coś dla Ciebie',
    hide: 'Schowaj',
    moveHint: 'Przeciągnij, żeby przenieść. Z klawiatury: strzałki, z Shift o większy krok.',
  },
);
