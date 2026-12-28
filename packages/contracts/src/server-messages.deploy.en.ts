import type { ServerMessageCatalog } from './server-messages.ts';

export const SERVER_MESSAGES_DEPLOY_EN = {
  deployCheckNotFound: 'This check after a deploy does not exist or you cannot see it',
  deployCheckNoRegression: 'There is no regression to handle here',
  deployCheckAlreadyHandled: 'Somebody already handled this regression. Refresh the page.',
  deployCheckAdminsOnly: 'Only an organization admin or owner can change the check after a deploy',
  'deployRegression.title': 'Errors went up after the deploy of {repo}#{number}',
  'deployRegression.newError': 'A new error appeared after the deploy of {repo}#{number}',
  'deployRegression.detail': 'Sessions with an error: {before} before, {after} after. New errors in the release: {issues}.',
  'deployFixTask.title': 'Fix the errors after the deploy of {repo}#{number}',
  'deployFixTask.description':
    'Sentry shows more errors after the deploy of the release that contains this pull request.\n\n- Pull request: {pullRequest}\n- Release in Sentry: {release}\n- Environment: {environment}\n- Sessions with an error: {before} before, {after} after\n- New errors in the release: {issues}\n\nThe release may contain other changes too. Nothing was rolled back or started: decide who looks at it.',
  'deployFixTask.release': 'Release in Sentry',
} as const satisfies ServerMessageCatalog;
