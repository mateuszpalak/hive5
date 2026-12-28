import { sm, type ServerMessage } from '../../../sdk.ts';

export const FIX_REASONS = {
  limit: sm('prFix.reason.limit'),
  dismissed: sm('prFix.reason.dismissed'),
  agent_asked: sm('prFix.reason.agentAsked'),
  nothing_pushed: sm('prFix.reason.nothingPushed'),
  run_failed: sm('prFix.reason.runFailed'),
  start_failed: sm('prFix.reason.startFailed'),
  unverified_push: sm('prFix.reason.unverifiedPush'),
  history_rewritten: sm('prFix.reason.historyRewritten'),
  limit_share: sm('prFix.reason.limitShare'),
  github_unavailable: sm('prFix.reason.githubUnavailable'),
  checks_unfinished: sm('prFix.reason.checksUnfinished'),
  other_push: sm('prFix.reason.otherPush'),
  switched_off: sm('prFix.reason.switchedOff'),
  closed_by_person: sm('prFix.reason.closedByPerson'),
  pull_closed: sm('prFix.reason.pullClosed'),
  not_agent_branch: sm('prFix.reason.notAgentBranch'),
  withdrawn: sm('prFix.reason.withdrawn'),
  no_write_access: sm('prFix.reason.noWriteAccess'),
} as const satisfies Record<string, ServerMessage>;
export type FixReason = keyof typeof FIX_REASONS;

export function reasonMessage(code: string | null): ServerMessage | null {
  return code !== null && Object.hasOwn(FIX_REASONS, code) ? FIX_REASONS[code as FixReason] : null;
}
