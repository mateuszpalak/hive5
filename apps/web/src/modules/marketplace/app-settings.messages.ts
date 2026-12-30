import { defineMessages } from '@/shell';

export const appSettingsMessages = defineMessages(
  'marketplace.appSettings',
  {
    inIntegrations: 'Configure in Settings → Integrations',
    inOwnTab: 'Configure in Settings → Integrations → {name}',
    credentialsByAdmin: "An organization admin enters this app's credentials in Settings → Integrations.",
    moduleOff: 'Turn on the {name} module in Settings → Features',
  },
  {
    inIntegrations: 'Skonfiguruj w Ustawienia → Integracje',
    inOwnTab: 'Skonfiguruj w Ustawienia → Integracje → {name}',
    credentialsByAdmin: 'Dane dostępowe tej aplikacji wpisuje administrator organizacji w Ustawienia → Integracje.',
    moduleOff: 'Włącz moduł {name} w Ustawienia → Funkcje',
  },
);
