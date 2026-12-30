import { DEPLOY_MIN_SESSIONS, type DeployFigures, type DeployRegressionReason, type DeployTraffic, type DeployUncertainReason } from '@hive/contracts';

const REGRESSION_MIN_RISE = 0.005;
const REGRESSION_MIN_RATIO = 1.5;
const REGRESSION_MIN_Z = 3;
const NOTICEABLE_Z = 2;
const NEW_ERROR_MIN_EVENTS = 20;
const NEW_ERROR_MIN_SHARE = 0.005;

export type DeployVerdict = { state: 'healthy'; reason: null } | { state: 'regression'; reason: DeployRegressionReason } | { state: 'uncertain'; reason: DeployUncertainReason };

const uncertain = (reason: DeployUncertainReason): DeployVerdict => ({ state: 'uncertain', reason });
const regression = (reason: DeployRegressionReason): DeployVerdict => ({ state: 'regression', reason });

export const errorRate = ({ sessions, errored }: Pick<DeployTraffic, 'sessions' | 'errored'>): number => (sessions > 0 ? errored / sessions : 0);

function riseInStandardErrors(before: DeployTraffic, after: DeployTraffic): number {
  const together = (before.errored + after.errored) / (before.sessions + after.sessions);
  const standardError = Math.sqrt(together * (1 - together) * (1 / before.sessions + 1 / after.sessions));
  return standardError > 0 ? (errorRate(after) - errorRate(before)) / standardError : 0;
}

export function deployVerdict({ before, after, newIssues, otherReleases }: DeployFigures): DeployVerdict {
  if (otherReleases.length) return uncertain('another_release');
  if (before.sessions + after.sessions === 0) return uncertain('no_sessions');
  if (after.sessions < DEPLOY_MIN_SESSIONS) return uncertain('little_traffic');
  if (before.sessions < DEPLOY_MIN_SESSIONS) return uncertain('no_comparison');
  const z = riseInStandardErrors(before, after);
  const rise = errorRate(after) - errorRate(before);
  if (z >= REGRESSION_MIN_Z && rise >= REGRESSION_MIN_RISE && errorRate(after) >= errorRate(before) * REGRESSION_MIN_RATIO) return regression('errors_rose');
  const manyEvents = Math.max(NEW_ERROR_MIN_EVENTS, after.sessions * NEW_ERROR_MIN_SHARE);
  if (newIssues.top.some((issue) => issue.events >= manyEvents)) return regression('new_error');
  if (newIssues.count > 0) return uncertain('new_issues');
  return z >= NOTICEABLE_Z ? uncertain('slight_rise') : { state: 'healthy', reason: null };
}
