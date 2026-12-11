import { defineMessages } from '@/shell';

export const appSettingsMessages = defineMessages(
  'marketplace.appSettings',
  {
    inIntegrations: 'Configure in Settings → Integrations',
    inOwnTab: 'Configure in Settings → {name}',
    credentialsByAdmin: "An organization admin enters this app's credentials in Settings → Integrations.",
    moduleOff: 'Turn on the {name} module in Settings → Modules',
  },
  {
    inIntegrations: 'Skonfiguruj w Ustawienia → Integracje',
    inOwnTab: 'Skonfiguruj w Ustawienia → {name}',
    credentialsByAdmin: 'Dane dostępowe tej aplikacji wpisuje administrator organizacji w Ustawienia → Integracje.',
    moduleOff: 'Włącz moduł {name} w Ustawienia → Moduły',
  },
);
