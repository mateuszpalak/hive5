import type { SERVER_MESSAGES_DEPLOY_EN } from './server-messages.deploy.en.ts';
import type { ServerTranslation } from './server-messages.ts';

export const SERVER_MESSAGES_DEPLOY_PL: ServerTranslation<typeof SERVER_MESSAGES_DEPLOY_EN> = {
  deployCheckNotFound: 'To sprawdzenie po wdrożeniu nie istnieje albo nie masz do niego dostępu',
  deployCheckNoRegression: 'Nie ma tu regresji do obsłużenia',
  deployCheckAlreadyHandled: 'Ktoś już zajął się tą regresją. Odśwież stronę.',
  deployCheckAdminsOnly: 'Sprawdzanie po wdrożeniu może zmienić tylko administrator lub właściciel organizacji',
  'deployRegression.title': 'Więcej błędów po wdrożeniu {repo}#{number}',
  'deployRegression.newError': 'Nowy błąd po wdrożeniu {repo}#{number}',
  'deployRegression.detail': 'Sesje z błędem: przedtem {before}, potem {after}. Nowe błędy w wydaniu: {issues}.',
  'deployFixTask.title': 'Napraw błędy po wdrożeniu {repo}#{number}',
  'deployFixTask.description':
    'Sentry pokazuje więcej błędów po wdrożeniu wydania, które zawiera ten pull request.\n\n- Pull request: {pullRequest}\n- Wydanie w Sentry: {release}\n- Środowisko: {environment}\n- Sesje z błędem: przedtem {before}, potem {after}\n- Nowe błędy w wydaniu: {issues}\n\nWydanie może zawierać też inne zmiany. Niczego nie wycofano ani nie uruchomiono: zdecyduj, kto się tym zajmie.',
  'deployFixTask.release': 'Wydanie w Sentry',
};
