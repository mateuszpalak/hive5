import type { SERVER_MESSAGES_REPOSITORIES_EN } from './server-messages.repositories.en.ts';
import type { ServerTranslation } from './server-messages.ts';

export const SERVER_MESSAGES_REPOSITORIES_PL: ServerTranslation<typeof SERVER_MESSAGES_REPOSITORIES_EN> = {
  noSuchRepository: 'Nie ma takiego repozytorium',
  repositoryDoesNotExist: 'Repozytorium nie istnieje',
  projectNoRepositoryAddOneSettings: 'Projekt nie ma repozytorium. Dodaj je w Ustawienia → Projekty',
  readinessNothingToFix: 'Ostatnie sprawdzenie nie pokazuje tu nic do naprawy. Sprawdź repozytorium ponownie',
  'readiness.instructions.title': 'Napisz instrukcje dla agentów w {repo}',
  'readiness.instructions.description':
    'Agenty czytają AGENTS.md lub CLAUDE.md, zanim zaczną. Bez tego zgadują zasady repozytorium.\n\nGotowe, gdy:\n- AGENTS.md w głównym folderze mówi, czym jest projekt, jak jest ułożony oraz jak go zainstalować, uruchomić i sprawdzić\n- wymienia, czego agentowi nie wolno\n- każde polecenie z tego pliku zostało uruchomione i działa',
  'readiness.commands.title': 'Doprowadź do działania polecenia przygotowania i startu {repo}',
  'readiness.commands.description':
    'Z działającymi poleceniami agent widzi uruchomioną aplikację i może sprawdzić swoją zmianę.\n\nGotowe, gdy:\n- polecenie przygotowania i polecenie startu działają w czystej kopii repozytorium, a aplikacja nasłuchuje na porcie z $PORT\n- port, ścieżka sprawdzenia i nazwy potrzebnych zmiennych są zapisane w tym zadaniu\n- administrator projektu wpisał je w ustawieniach projektu, w części „Środowisko projektu”',
  'readiness.tests.title': 'Dodaj testy i polecenie testów w {repo}',
  'readiness.tests.description':
    'Testy mówią agentowi, czy jego zmiana czegoś nie zepsuła.\n\nGotowe, gdy:\n- jedno polecenie uruchamia testy (na przykład skrypt „test”)\n- najważniejsze zachowanie ma test, a testy przechodzą\n- instrukcje dla agentów podają to polecenie',
  'readiness.lint.title': 'Skonfiguruj linter w {repo}',
  'readiness.lint.description':
    'Linter pokazuje agentowi błędy i problemy ze stylem, zanim zmianę przeczyta człowiek.\n\nGotowe, gdy:\n- jedno polecenie uruchamia linter z regułami zapisanymi w repozytorium\n- przechodzi na obecnym kodzie\n- instrukcje dla agentów podają to polecenie',
  'readiness.types.title': 'Skonfiguruj sprawdzanie typów w {repo}',
  'readiness.types.description':
    'Sprawdzanie typów wyłapuje błędne nazwy i dane w kodzie, którego agent nie uruchomił.\n\nGotowe, gdy:\n- jedno polecenie sprawdza typy\n- przechodzi na obecnym kodzie\n- instrukcje dla agentów podają to polecenie',
  'readiness.ci.title': 'Uruchamiaj sprawdzenia {repo} w CI',
  'readiness.ci.description':
    'CI sprawdza każdą zmianę w czystym miejscu, niezależnie od tego, co agent podał jako uruchomione.\n\nGotowe, gdy:\n- CI uruchamia dostępne testy, linter i sprawdzanie typów dla każdego pull requesta\n- przechodzi na domyślnej gałęzi',
  'readiness.branch_protection.title': 'Zabezpiecz domyślną gałąź {repo}',
  'readiness.branch_protection.description':
    'Bez zabezpieczenia zmiana może trafić na domyślną gałąź bez przeglądu i bez sprawdzeń.\n\nTo ustawienie na GitHubie: zmienia je osoba, która administruje repozytorium, a nie agent.\n\nGotowe, gdy:\n- domyślna gałąź przyjmuje zmiany tylko przez pull requesty\n- sprawdzenia CI są wymagane przed scaleniem',
};
