import type { ServerMessageCatalog } from './server-messages.ts';
import { SERVER_MESSAGES_DEPLOY_EN } from './server-messages.deploy.en.ts';
import { SERVER_MESSAGES_EVIDENCE_EN } from './server-messages.evidence.en.ts';
import { SERVER_MESSAGES_MERGE_EN } from './server-messages.merge.en.ts';
import { SERVER_MESSAGES_STREAMS_EN } from './server-messages.streams.en.ts';

export const SERVER_MESSAGES_REVIEWS_EN = {
  ...SERVER_MESSAGES_DEPLOY_EN,
  ...SERVER_MESSAGES_EVIDENCE_EN,
  ...SERVER_MESSAGES_MERGE_EN,
  ...SERVER_MESSAGES_STREAMS_EN,
  reviewVersionOutdated: 'The decision is about version v{version}, but the latest is v{latest}; refresh the review',
  versionAlreadyOnBranch: 'This version is already saved on the branch',
  couldNotReadChanges: 'Could not read the changes',
  mergeInProgress: 'A merge of this result is in progress',
  mergeNotRecorded: 'The result was committed as {commit}, but the review changed in the meantime; refresh it',
  secondOpinionNeedsAnotherAgent: 'Choose an agent other than the author of this result',
  reviewRuleGone: 'This proposal of a rule is no longer open; refresh the review',
  reviewRuleNotSaved: 'The rule was not saved: turn the Knowledge module on',
  agentRevisingWait: 'The agent is revising this version; wait for the new version',
  versionAlreadyAccepted: 'Version v{version} is already accepted',
  reviewChangedRefresh: 'The review changed in the meantime; refresh it',
  agentAlreadyRevising: 'The agent is already revising this version',
  acceptLatestFirst: 'First accept the latest version ("Accept this version"); only an accepted result can be saved on the branch',
  agentWorkingInDirectory: 'The agent is working in this working directory now; wait until it finishes',
  workingDirectoryChanged: 'The files in the working directory changed since the accepted version; ask the agent for a new version or revert the changes',
  workingDirectoryNotOnReview: 'The working directory left the branch {branch} of this review or rewrote its history; switch back or ask the agent for a new version',
  deviceCoreNeedsUpdateForMerge: 'Update Hive5 Core on this device: its version cannot save a reviewed result on the branch safely',
  resultHasUnreviewedChanges: 'The result would also carry changes that were never reviewed; push the branch yourself or start a new review',
} as const satisfies ServerMessageCatalog;
