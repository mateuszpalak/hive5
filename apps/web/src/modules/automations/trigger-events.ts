import type { AutomationDeliveryProblem } from '@hive/contracts';
import { triggerEventMessages } from './trigger-events.messages';
import type { AutomationOptions, AutomationRunRecord, IntegrationSummary } from './types';

const { t } = triggerEventMessages;

const GITHUB_EVENTS = {
  'pull_request.opened': 'pullOpened',
  'pull_request.reopened': 'pullReopened',
  'pull_request.synchronize': 'pullSynchronized',
  'pull_request.ready_for_review': 'pullReady',
  'pull_request.closed': 'pullClosed',
  'pull_request.*': 'pullAny',
  'checks.finished': 'checksFinished',
  'review.submitted': 'reviewSubmitted',
  'review_comment.created': 'reviewComment',
  'merge_conflict.found': 'conflictFound',
} as const;

const GITHUB_EVENT_HELP = {
  'checks.finished': 'checksFinishedHelp',
  'review.submitted': 'reviewSubmittedHelp',
  'review_comment.created': 'reviewCommentHelp',
  'merge_conflict.found': 'conflictFoundHelp',
} as const;

const FILTER_VALUES: Record<string, string[]> = {
  'checks.conclusion': ['failure', 'success'],
  'review.state': ['approved', 'changes_requested', 'commented'],
};

function lookup<V>(map: Record<string, V>, key: string): V | undefined {
  return Object.hasOwn(map, key) ? map[key] : undefined;
}

export function eventLabel(source: string, event: string, fallback = event): string {
  const key = source === 'github' ? lookup(GITHUB_EVENTS, event) : undefined;
  return key ? t(key) : fallback;
}

export function eventHelp(source: string, event: string): string | null {
  const key = source === 'github' ? lookup(GITHUB_EVENT_HELP, event) : undefined;
  return key ? t(key) : null;
}

export function filterValues(path: string): string[] {
  return lookup(FILTER_VALUES, path.trim()) ?? [];
}

export function withEventLabels(options: AutomationOptions): AutomationOptions {
  return { ...options, apps: options.apps.map((a) => ({ ...a, events: a.events.map((e) => ({ ...e, label: eventLabel(a.slug, e.event, e.label) })) })) };
}

export function problemText(problem: AutomationDeliveryProblem, source: string): string {
  const { kind, name, confirmed } = problem;
  if (kind === 'version') return t('versionTooOld', { name });
  if (source !== 'github') return t('appProblem', { name });
  if (kind === 'permission') return t('permission', { name });
  return confirmed ? t('eventMissing', { name }) : t('eventUnseen', { name });
}

export interface TriggerProblem {
  text: string;
  blocked: boolean;
}

export function triggerProblems(integration: IntegrationSummary | undefined, event: string, polling: boolean): TriggerProblem[] {
  const delivery = integration?.delivery;
  if (!integration || !delivery) return [];
  const polled = delivery.polling.pollers.some((p) => p.events.includes(event));
  if (polling && lookup(GITHUB_EVENT_HELP, event) && !polled) return [{ text: t('notPolled'), blocked: true }];
  return (delivery.problems ?? []).filter((p) => p.triggers.includes(event)).map((p) => ({ text: problemText(p, integration.slug), blocked: p.confirmed }));
}

export function guardedRunText(run: Pick<AutomationRunRecord, 'output'>): string | null {
  const reason = run.output && 'reason' in run.output ? run.output['reason'] : null;
  if (reason === 'own_effect') return t('ownEffect');
  if (reason === 'pr_fix') return t('prFix');
  return reason === 'feedback_limit' ? t('feedbackLimit') : null;
}
