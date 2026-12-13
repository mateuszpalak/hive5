import { defineMessages } from '@/lib/i18n';

export const companionMessages = defineMessages(
  'app.companion',
  {
    defaultName: 'Guide',
    open: 'Chat with {name}',
    news: '{name} has something for you',
    moveHint: 'Drag to move. With the keyboard: arrow keys, Shift for bigger steps.',
  },
  {
    defaultName: 'Przewodnik',
    open: 'Czat: {name}',
    news: '{name} ma coś dla Ciebie',
    moveHint: 'Przeciągnij, żeby przenieść. Z klawiatury: strzałki, z Shift o większy krok.',
  },
);
