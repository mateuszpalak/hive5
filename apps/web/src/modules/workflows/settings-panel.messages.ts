import { defineMessages } from '@/shell';

export const settingsPanelMessages = defineMessages(
  'workflows.settingsPanel',
  {
    'value.org': 'rules for the organization',
    'value.orgNone': 'no organization rules',
    'value.projects': { one: '{count} project with its own rules', other: '{count} projects with their own rules' },
    hint: 'Who must approve workflow gates, for the organization and per project',
  },
  {
    'value.org': 'reguły dla organizacji',
    'value.orgNone': 'brak reguł organizacji',
    'value.projects': {
      one: '{count} projekt z własnymi regułami',
      few: '{count} projekty z własnymi regułami',
      many: '{count} projektów z własnymi regułami',
      other: '{count} projektu z własnymi regułami',
    },
    hint: 'Kto musi zatwierdzić bramki workflow, w organizacji i w projektach',
  },
);
