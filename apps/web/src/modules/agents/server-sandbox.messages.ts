import { defineMessages } from '@/shell';

/** PLQ-635: the sandbox chips (PLQ-554, PLQ-556) and the transitional server mode banner (PLQ-575), moved from the shell. */
export const serverSandboxMessages = defineMessages(
  'serverSandbox',
  {
    'serverMode.title': 'Agents can run on this server (transitional mode)',
    'serverMode.body':
      'HIVE_LEGACY_SERVER_RUNTIME=1 lets agents run on the Hive5 server without an OS sandbox. The mode is transitional and will be removed in the next release: give everyone a device or a VPS runner, then turn it off.',
    'serverMode.hide': 'Hide',
    'sandbox.none': 'No sandbox',
    'sandbox.on': 'Sandbox: {kind}',
    'sandbox.onHint': 'The agent ran in an OS sandbox: it saw the project, its own settings and the extra paths of the device only.',
    'sandbox.deviceHint': 'This run had no OS sandbox on the device: the agent could read and change every file of the device user. See Settings → Devices → Sandbox.',
    'sandbox.serverHint':
      'Agents on the Hive5 server run without an OS sandbox: they can reach whatever the server lets their session user reach. Run them on a device or a VPS runner with a sandbox.',
  },
  {
    'serverMode.title': 'Agenty mogą działać na tym serwerze (tryb przejściowy)',
    'serverMode.body':
      'HIVE_LEGACY_SERVER_RUNTIME=1 pozwala agentom działać na serwerze Hive5 bez sandboxa systemowego. To tryb przejściowy, który zniknie w następnym wydaniu: daj każdemu urządzenie lub runner VPS, a potem go wyłącz.',
    'serverMode.hide': 'Ukryj',
    'sandbox.none': 'Bez sandboxa',
    'sandbox.on': 'Sandbox: {kind}',
    'sandbox.onHint': 'Agent działał w sandboxie systemowym: widział tylko projekt, własne ustawienia i dodatkowe ścieżki urządzenia.',
    'sandbox.deviceHint': 'Ten przebieg nie miał sandboxa systemowego na urządzeniu: agent mógł czytać i zmieniać każdy plik użytkownika urządzenia. Zobacz Ustawienia → Urządzenia → Sandbox.',
    'sandbox.serverHint':
      'Agenty na serwerze Hive5 działają bez sandboxa systemowego: sięgają wszędzie tam, dokąd serwer wpuszcza użytkownika ich sesji. Uruchamiaj je na urządzeniu lub runnerze VPS z sandboxem.',
  },
);
