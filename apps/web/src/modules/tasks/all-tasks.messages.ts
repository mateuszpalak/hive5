import { defineMessages } from '@/shell';

export const allTasksMessages = defineMessages(
  'tasks.all',
  {
    projects: 'Projects',
    openBoard: 'Open the board',
    more: '{count} more on the board',
    withoutTasks: 'No tasks yet:',
    empty: 'No tasks yet',
    noMatch: 'No tasks here',
    noMatchHint: 'Pick another view or clear the filter.',
    loadFailed: 'Could not load the tasks of {project}',
  },
  {
    projects: 'Projekty',
    openBoard: 'Otwórz tablicę',
    more: 'Jeszcze {count} na tablicy',
    withoutTasks: 'Jeszcze bez zadań:',
    empty: 'Nie ma jeszcze zadań',
    noMatch: 'Nie ma tu zadań',
    noMatchHint: 'Wybierz inny widok albo wyczyść filtr.',
    loadFailed: 'Nie udało się wczytać zadań projektu {project}',
  },
);
