import type { SERVER_MESSAGES_DEVICES_EN } from './server-messages.devices.en.ts';
import type { ServerTranslation } from './server-messages.ts';

export const SERVER_MESSAGES_DEVICES_PL: ServerTranslation<typeof SERVER_MESSAGES_DEVICES_EN> = {
  deviceNotFound: 'Nie znaleziono urządzenia',
  environmentPersonOnly: 'Polecenia uruchamiane na urządzeniach ustawia i dopuszcza osoba w aplikacji Hive5; token API (skrypt, MCP, agent) nie może tego zrobić',
  environmentChanged: 'Polecenia zmieniły się w międzyczasie. Przeczytaj nowe, zanim je dopuścisz',
  deviceSettingsChangedOwner: 'Ustawienia urządzenia zmienia jego właściciel',
  onlyDeviceOwnerSeesLocalSessions: 'Lokalne sesje widzi tylko właściciel urządzenia',
  herdrIntegrationOff: 'Integracja z herdr jest wyłączona. Włącz ją w Ustawienia → Eksperymentalne',
  showingHerdrSessionsTurnedOffDevice: 'Pokazywanie sesji herdr jest wyłączone dla tego urządzenia',
  noSuchSessionMayEnded: 'Nie ma takiej sesji (mogła się zakończyć)',
  orcaIntegrationOff: 'Integracja z Orca jest wyłączona. Włącz ją w Ustawienia → Eksperymentalne',
  showingOrcaSessionsTurnedOffDevice: 'Pokazywanie sesji Orca jest wyłączone dla tego urządzenia',
  orcaLiveNotSupported: 'To urządzenie nie pokazuje jeszcze terminali Orca na żywo; zaktualizuj aplikację Hive5 (do tego czasu: podgląd tylko do odczytu)',
  orcaHandoffOnlyOwnDevice: 'Tylko właściciel urządzenia może na nim przekazać zadanie do Orca',
  orcaHandoffNotSupported: 'To urządzenie nie umie jeszcze przekazywać zadań do Orca; zaktualizuj aplikację Hive5',
  orcaHandoffFailed: 'Orca nie przyjęła zadania: {error}',
  orcaHandoffOnlyPerson: 'Zadanie do Orca przekazuje tylko człowiek w aplikacji Hive5, nie token API',
  orcaHandoffNotFound: 'Nie znaleziono przekazania do Orca',
  rexIntegrationOff: 'Integracja z Rex jest wyłączona. Włącz ją w Ustawienia → Eksperymentalne',
  showingRexSessionsTurnedOffDevice: 'Pokazywanie sesji Rex jest wyłączone dla tego urządzenia',
};
