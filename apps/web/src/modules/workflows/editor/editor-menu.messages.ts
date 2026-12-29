import { defineMessages } from '@/shell';

export const editorMenuMessages = defineMessages(
  'workflows.editorMenu',
  {
    hint: 'Restoring puts an earlier version in the editor. Nothing changes until you save.',
    current: 'Current',
    restore: 'Restore',
    restoreLabel: 'Restore version {version}',
  },
  {
    hint: 'Przywrócenie wczytuje wcześniejszą wersję do edytora. Nic się nie zmieni, dopóki nie zapiszesz.',
    current: 'Bieżąca',
    restore: 'Przywróć',
    restoreLabel: 'Przywróć wersję {version}',
  },
);
