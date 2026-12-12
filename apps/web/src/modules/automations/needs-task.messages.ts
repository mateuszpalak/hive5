import { defineMessages } from '@/shell';

export const needsTaskMessages = defineMessages(
  'automations.needsTask',
  {
    badge: 'Needs a task',
    noTask: 'This workflow needs a task, and no task reaches this action. Without one the run fails at once.',
    noProject: 'Choose a project for the “Create task” action before this one, or give the automation a project.',
    addCreateTask: 'Add “Create task”',
    tooManyActions: 'An automation has at most 10 actions.',
  },
  {
    badge: 'Potrzebuje zadania',
    noTask: 'Ten workflow potrzebuje zadania, a do tej akcji żadne zadanie nie dociera. Bez niego uruchomienie od razu się nie powiedzie.',
    noProject: 'Wybierz projekt w akcji „Utwórz zadanie” przed tą akcją albo przypisz automatyzację do projektu.',
    addCreateTask: 'Dodaj „Utwórz zadanie”',
    tooManyActions: 'Automatyzacja ma najwyżej 10 akcji.',
  },
);
