import { defineMessages } from '@/shell';

export const settingsPanelMessages = defineMessages(
  'automations.settingsPanel',
  {
    hint: 'GitHub, Sentry and webhooks that start automations',
    'state.on': 'Set up and on',
    'state.off': 'Off',
    'state.notSetUp': 'Not set up',
    'state.unavailable': 'Unavailable',
    'value.on': 'set up and on',
    'value.off': 'off',
    'value.notSetUp': 'not set up',
    'value.unavailable': 'unavailable',
    'value.noneInstalled': 'none installed',
    unknownIntegration: 'This integration is not installed',
  },
  {
    hint: 'GitHub, Sentry i webhooki, które uruchamiają automatyzacje',
    'state.on': 'Skonfigurowana i włączona',
    'state.off': 'Wyłączona',
    'state.notSetUp': 'Nie skonfigurowano',
    'state.unavailable': 'Niedostępna',
    'value.on': 'skonfigurowana i włączona',
    'value.off': 'wyłączona',
    'value.notSetUp': 'nie skonfigurowano',
    'value.unavailable': 'niedostępna',
    'value.noneInstalled': 'brak zainstalowanych',
    unknownIntegration: 'Ta integracja nie jest zainstalowana',
  },
);
