import type { SERVER_MESSAGES_REVIEWS_EN } from './server-messages.reviews.en.ts';
import type { ServerTranslation } from './server-messages.ts';
import { SERVER_MESSAGES_DEPLOY_PL } from './server-messages.deploy.pl.ts';
import { SERVER_MESSAGES_EVIDENCE_PL } from './server-messages.evidence.pl.ts';
import { SERVER_MESSAGES_MERGE_PL } from './server-messages.merge.pl.ts';
import { SERVER_MESSAGES_STREAMS_PL } from './server-messages.streams.pl.ts';

export const SERVER_MESSAGES_REVIEWS_PL: ServerTranslation<typeof SERVER_MESSAGES_REVIEWS_EN> = {
  ...SERVER_MESSAGES_DEPLOY_PL,
  ...SERVER_MESSAGES_EVIDENCE_PL,
  ...SERVER_MESSAGES_MERGE_PL,
  ...SERVER_MESSAGES_STREAMS_PL,
  reviewVersionOutdated: 'Decyzja dotyczy wersji v{version}, ale najnowsza jest v{latest}; odśwież przegląd',
  versionAlreadyOnBranch: 'Ta wersja jest już zapisana na gałęzi',
  couldNotReadChanges: 'Nie udało się odczytać zmian',
  mergeInProgress: 'Trwa zapisywanie tego wyniku na gałęzi',
  mergeNotRecorded: 'Wynik zapisano jako {commit}, ale recenzja w międzyczasie się zmieniła; odśwież ją',
  secondOpinionNeedsAnotherAgent: 'Wybierz innego agenta niż autor tego wyniku',
  reviewRuleGone: 'Ta propozycja reguły nie jest już aktualna; odśwież przegląd',
  reviewRuleNotSaved: 'Nie zapisano reguły: włącz moduł Wiedza',
  agentRevisingWait: 'Agent poprawia tę wersję; poczekaj na nową wersję',
  versionAlreadyAccepted: 'Wersja v{version} jest już przyjęta',
  reviewChangedRefresh: 'Przegląd zmienił się w międzyczasie; odśwież go',
  agentAlreadyRevising: 'Agent już poprawia tę wersję',
  acceptLatestFirst: 'Najpierw przyjmij najnowszą wersję ("Przyjmij tę wersję"); na gałęzi można zapisać tylko przyjęty wynik',
  agentWorkingInDirectory: 'Agent pracuje teraz w tym katalogu roboczym; poczekaj, aż skończy',
  workingDirectoryChanged: 'Pliki w katalogu roboczym zmieniły się od przyjętej wersji; poproś agenta o nową wersję albo cofnij zmiany',
  workingDirectoryNotOnReview: 'Katalog roboczy nie jest już na gałęzi {branch} tej recenzji albo jego historia nie zaczyna się tam, gdzie recenzja; wróć na nią albo poproś agenta o nową wersję',
  deviceCoreNeedsUpdateForMerge: 'Zaktualizuj Hive5 Core na tym urządzeniu: ta wersja nie zapisze bezpiecznie przejrzanego wyniku na gałęzi',
  resultHasUnreviewedChanges: 'Wynik zawierałby też zmiany, których nikt nie przejrzał; wypchnij gałąź samodzielnie albo rozpocznij nową recenzję',
};
