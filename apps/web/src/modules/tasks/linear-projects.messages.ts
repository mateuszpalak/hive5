import { defineMessages } from '@/shell';

export const linearProjectMessages = defineMessages(
  'tasksLinearProjects',
  {
    linearProject: 'Linear project',
    allLinearProjects: 'All Linear projects',
    noLinearProject: 'Without a Linear project',
    hiddenByLinear: 'Not on the board: its Linear project is not chosen in the project settings.',
    finishSetup: 'Finish connecting Linear',
    setupNeeded: 'Tasks from Linear appear after you add the API key and the team.',
    setupByAdmin: 'An admin has to add the API key and the team.',
  },
  {
    linearProject: 'Projekt Linear',
    allLinearProjects: 'Wszystkie projekty Linear',
    noLinearProject: 'Bez projektu Linear',
    hiddenByLinear: 'Nie ma go na tablicy: jego projekt Linear nie jest wybrany w ustawieniach projektu.',
    finishSetup: 'Dokończ łączenie z Linear',
    setupNeeded: 'Zadania z Linear pojawią się, gdy podasz klucz API i zespół.',
    setupByAdmin: 'Klucz API i zespół musi podać administrator.',
  },
);
