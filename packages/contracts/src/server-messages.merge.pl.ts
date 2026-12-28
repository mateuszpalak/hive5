import type { SERVER_MESSAGES_MERGE_EN } from './server-messages.merge.en.ts';
import type { ServerTranslation } from './server-messages.ts';

export const SERVER_MESSAGES_MERGE_PL: ServerTranslation<typeof SERVER_MESSAGES_MERGE_EN> = {
  mergePersonInAppOnly: 'Pull request może scalić tylko zalogowana osoba, w aplikacji Hive5. Nie zrobi tego token API, agent ani automatyzacja.',
  mergeAdminsOnly:
    'Scalanie używa tokenu GitHub organizacji, więc tutaj może scalić tylko administrator lub właściciel organizacji, który widzi ten przebieg. Jeśli masz uprawnienia na GitHubie, możesz scalić tam.',
  mergePullRequestNotOfRun: 'Ten pull request nie należy do tego przebiegu',
  mergeRepoNotInProject: 'Repozytorium {repo} nie należy do tego projektu, więc nie można go stąd scalić',
  mergeFromFork: 'Ten pull request pochodzi z forka. Scal go na GitHubie.',
  mergeGithubNotConnected: 'GitHub nie jest połączony w Ustawieniach, Integracje',
  mergeGithubNotReadable: 'GitHub nie odpowiedział, więc Hive5 nie może pokazać stanu tego pull requesta. Spróbuj ponownie za chwilę.',
  mergeTokenCannotWrite:
    'Połączony token GitHub nie może scalać w tym repozytorium. Administrator musi dać mu na GitHubie prawo zapisu do Contents i Pull requests albo połączyć inny token w Ustawieniach, Integracje.',
  mergeGateWaiting: 'Bramka „{gate}” tego przebiegu nadal czeka na decyzję. Najpierw zdecyduj: scalenie by ją ominęło.',
  mergeGateAhead: 'Ten przebieg nie doszedł jeszcze do bramki „{gate}”. Scalenie teraz by ją ominęło.',
  mergeGateNotPassed: 'Bramka „{gate}” tego przebiegu nie została zatwierdzona, więc nie można stąd scalić tego pull requesta',
  mergeOtherRunGate: 'Inny przebieg workflow, który pracuje nad tym pull requestem, ma jeszcze niezatwierdzoną bramkę. Scalenie teraz by ją ominęło.',
  mergeNewerRun: 'Nowszy przebieg zmienił tę pracę. Scal z najnowszego przebiegu.',
  mergeAlreadyClosed: 'Ten pull request został zamknięty bez scalenia',
  mergeDraft: 'Ten pull request jest szkicem. Najpierw oznacz go na GitHubie jako gotowy do recenzji.',
  mergeConflicts: 'Ten pull request ma konflikty z {base}. Najpierw trzeba je rozwiązać.',
  mergeBehind: 'Gałąź jest w tyle za {base}, a GitHub wymaga aktualnej. Najpierw zaktualizuj gałąź.',
  mergeProtected: 'Reguły gałęzi {base} na GitHubie nie pozwalają jeszcze na to scalenie: brakuje wymaganej recenzji lub wymaganego sprawdzenia. Hive5 nigdy nie omija tych reguł.',
  mergeStillChecking: 'GitHub nadal sprawdza, czy ten pull request można scalić',
  mergeHeadMoved: 'Pull request zmienił się po jego otwarciu, więc nic nie zostało scalone. Obejrzyj nowy commit i zdecyduj ponownie.',
  mergeMethodNotAllowed: 'To repozytorium nie pozwala na ten sposób scalania. Wybierz inny.',
  mergeRefusedByGithub: 'GitHub odmówił scalenia: {reason}',
  mergeRefusedWithoutReason: 'GitHub odmówił scalenia i nie podał powodu. Otwórz pull request na GitHubie, żeby zobaczyć jego stan.',
  mergeNotConfirmed: 'GitHub nie potwierdził scalenia. Nic nie jest jeszcze zapisane jako scalone. Sprawdź stan pull requesta, zanim spróbujesz ponownie.',
};
