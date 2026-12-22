import { defineMessages } from '@/shell';

export const sandboxBadgeMessages = defineMessages(
  'sandboxBadge',
  {
    'sandbox.none': 'No sandbox',
    'sandbox.on': 'Sandbox: {kind}',
    'sandbox.onHint': 'The agent ran in an OS sandbox: it saw the project, its own settings and the extra paths of the device only.',
    'sandbox.deviceHint': 'This run had no OS sandbox on the device: the agent could read and change every file of the device user. See Settings → Devices → Sandbox.',
    'sandbox.serverHint': 'This run worked on the Hive5 server without an OS sandbox: the agent could reach whatever the server let its session user reach. Agents do not run on the server any more.',
  },
  {
    'sandbox.none': 'Bez sandboxa',
    'sandbox.on': 'Sandbox: {kind}',
    'sandbox.onHint': 'Agent działał w sandboxie systemowym: widział tylko projekt, własne ustawienia i dodatkowe ścieżki urządzenia.',
    'sandbox.deviceHint': 'Ten przebieg nie miał sandboxa systemowego na urządzeniu: agent mógł czytać i zmieniać każdy plik użytkownika urządzenia. Zobacz Ustawienia → Urządzenia → Sandbox.',
    'sandbox.serverHint':
      'Ten przebieg działał na serwerze Hive5 bez sandboxa systemowego: agent sięgał wszędzie tam, dokąd serwer wpuszczał użytkownika jego sesji. Agenty nie działają już na serwerze.',
  },
);
