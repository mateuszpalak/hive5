import { defineMessages } from '@/shell';

/** PLQ-635: the chat items and commands of the ⌘K palette, moved from the shell. */
export const chatPaletteMessages = defineMessages(
  'chatPalette',
  {
    'palette.markRead': 'Mark channel as read',
    'palette.nextUnread': 'Next unread channel',
    'palette.openFailed': 'Could not open the conversation',
    'palette.markReadFailed': 'Could not mark as read',
    you: 'You',
    unknownUser: 'Unknown user',
    agent: 'Agent',
    'shortcuts.noUnread': 'No unread conversations',
  },
  {
    'palette.markRead': 'Oznacz kanał jako przeczytany',
    'palette.nextUnread': 'Następny nieprzeczytany kanał',
    'palette.openFailed': 'Nie udało się otworzyć rozmowy',
    'palette.markReadFailed': 'Nie udało się oznaczyć jako przeczytane',
    you: 'Ty',
    unknownUser: 'Nieznany użytkownik',
    agent: 'Agent',
    'shortcuts.noUnread': 'Brak nieprzeczytanych rozmów',
  },
);
