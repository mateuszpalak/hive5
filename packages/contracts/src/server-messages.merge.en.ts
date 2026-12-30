import type { ServerMessageCatalog } from './server-messages.ts';

export const SERVER_MESSAGES_MERGE_EN = {
  mergePersonInAppOnly: 'Only a signed-in person can merge a pull request, in the Hive5 app. An API token, an agent or an automation cannot.',
  mergeAdminsOnly:
    'Merging uses the GitHub token of the organization, so only an organization admin or owner who can read this run can merge here. You can still merge on GitHub if you have the rights there.',
  mergePullRequestNotOfRun: 'This pull request does not belong to this run',
  mergeRepoNotInProject: "The repository {repo} is not one of this project's repositories, so it cannot be merged from here",
  mergeFromFork: 'This pull request comes from a fork. Merge it on GitHub.',
  mergeGithubNotConnected: 'GitHub is not connected in Settings, Integrations',
  mergeGithubNotReadable: 'GitHub did not answer, so Hive5 cannot show the state of this pull request. Try again in a moment.',
  mergeTokenCannotWrite:
    'The connected GitHub token may not merge in this repository. An admin has to give it write access to Contents and Pull requests on GitHub, or connect another token in Settings, Integrations.',
  mergeGateWaiting: 'The gate "{gate}" of this run still waits for a decision. Decide it first: merging would go around it.',
  mergeGateAhead: 'This run has not reached the gate "{gate}" yet. Merging now would go around it.',
  mergeGateNotPassed: 'The gate "{gate}" of this run was not approved, so this pull request cannot be merged from here',
  mergeOtherRunGate: 'Another workflow run that works on this pull request has a gate that is not approved yet. Merging now would go around it.',
  mergeNewerRun: 'A newer run changed this work. Merge from the newest run.',
  mergeAlreadyClosed: 'This pull request was closed without merging',
  mergeDraft: 'This pull request is a draft. Mark it as ready for review on GitHub first.',
  mergeConflicts: 'This pull request has conflicts with {base}. They have to be solved first.',
  mergeBehind: 'The branch is behind {base}, and GitHub requires it to be up to date. Update the branch first.',
  mergeProtected: 'The rules of the branch {base} on GitHub do not allow this merge yet: a required review or a required check is missing. Hive5 never goes around these rules.',
  mergeStillChecking: 'GitHub is still checking whether this pull request can be merged',
  mergeHeadMoved: 'The pull request changed after you opened it, so nothing was merged. Look at the new commit and decide again.',
  mergeMethodNotAllowed: 'This repository does not allow this way of merging. Choose another one.',
  mergeRefusedByGithub: 'GitHub refused the merge: {reason}',
  mergeRefusedWithoutReason: 'GitHub refused the merge and gave no reason. Open the pull request on GitHub to see its state.',
  mergeNotConfirmed: 'GitHub did not confirm the merge. Nothing is recorded as merged yet. Check the state of the pull request before you try again.',
} as const satisfies ServerMessageCatalog;
