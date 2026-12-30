import { defineMessages } from '@/shell';

export const settingsPanelMessages = defineMessages(
  'knowledge.settingsPanel',
  {
    label: 'Knowledge search',
    hint: 'Semantic search over the organization knowledge and its index',
    'value.on': 'on',
    'value.off': 'off',
    'value.error': 'on, but the model does not work',
    'value.unavailable': 'not available on this server',
    modelLabel: 'Model',
    modelDimensions: '({dimensions} dimensions)',
  },
  {
    label: 'Wyszukiwanie w Wiedzy',
    hint: 'Wyszukiwanie semantyczne w wiedzy organizacji i jego indeks',
    'value.on': 'włączone',
    'value.off': 'wyłączone',
    'value.error': 'włączone, ale model nie działa',
    'value.unavailable': 'niedostępne na tym serwerze',
    modelLabel: 'Model',
    modelDimensions: '({dimensions} wym.)',
  },
);
