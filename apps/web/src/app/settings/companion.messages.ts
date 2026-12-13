import { defineMessages } from '@/lib/i18n';

export const companionSettingsMessages = defineMessages(
  'settings.companion',
  {
    title: 'Guide on the desktop',
    description: 'The Guide sits on your computer desktop, on top of other windows. Drag it anywhere; click it to open a small chat with the Guide, click again to close it.',
    show: 'Show the Guide on the desktop',
    showBody: 'Only on this computer, and only this switch hides it. A dot appears when the Guide has something for you.',
    size: 'Size',
    'size.small': 'Small',
    'size.medium': 'Medium',
    position: 'Position',
    positionBody: 'Puts the Guide back in the bottom-right corner of the main screen.',
    reset: 'Reset position',
    resetDone: 'The Guide is back in the corner',
    failed: 'Could not change the Guide on the desktop',
  },
  {
    title: 'Przewodnik na pulpicie',
    description: 'Przewodnik siedzi na pulpicie komputera, nad innymi oknami. Przeciągnij go w dowolne miejsce. Kliknięcie otwiera mały czat z Przewodnikiem, a ponowne kliknięcie go zamyka.',
    show: 'Pokazuj Przewodnika na pulpicie',
    showBody: 'Tylko na tym komputerze i tylko ten przełącznik go chowa. Kropka pojawia się, gdy Przewodnik ma coś dla Ciebie.',
    size: 'Rozmiar',
    'size.small': 'Mały',
    'size.medium': 'Średni',
    position: 'Pozycja',
    positionBody: 'Przenosi Przewodnika z powrotem do prawego dolnego rogu głównego ekranu.',
    reset: 'Przywróć pozycję',
    resetDone: 'Przewodnik wrócił do rogu',
    failed: 'Nie udało się zmienić Przewodnika na pulpicie',
  },
);
