import { defineMessages } from '@/shell';

export const addDeviceMessages = defineMessages(
  'addDevice',
  {
    'option.desktop': 'Download the desktop app',
    'option.desktopHelp': 'macOS, Windows and Linux. It runs agents on your computer in a sandbox.',
    'option.thisComputer': 'Use this computer',
    'option.thisComputerHelp': 'Turn on the runner of this Hive5 app in Settings → Devices.',
    'option.vps': 'Add server (VPS)',
    'option.vpsHelp': 'Your own Linux server keeps working when your laptop sleeps.',
    'option.host': "Run agents on this server's host",
    'option.hostHelp': 'For a self-hosted install: install the runner on the host, outside Docker, as your device.',
    'host.title': 'Register this host as your runner',
    'host.hide': 'Hide the host steps',
    'noDevice.inline': 'You have no device that can run agents.',
  },
  {
    'option.desktop': 'Pobierz aplikację desktop',
    'option.desktopHelp': 'macOS, Windows i Linux. Uruchamia agenty na Twoim komputerze w sandboxie.',
    'option.thisComputer': 'Użyj tego komputera',
    'option.thisComputerHelp': 'Włącz runner tej aplikacji Hive5 w Ustawienia → Urządzenia.',
    'option.vps': 'Dodaj serwer (VPS)',
    'option.vpsHelp': 'Twój własny serwer z Linuxem działa także wtedy, gdy laptop śpi.',
    'option.host': 'Uruchamiaj agenty na hoście tego serwera',
    'option.hostHelp': 'Dla instalacji self-hosted: zainstaluj runner na hoście, poza Dockerem, jako swoje urządzenie.',
    'host.title': 'Zarejestruj ten host jako swój runner',
    'host.hide': 'Ukryj kroki dla hosta',
    'noDevice.inline': 'Nie masz urządzenia, które może uruchamiać agenty.',
  },
);
