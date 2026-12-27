import { roleAtLeast, type Id, type LimitPause, type LimitPauseAction, type OrgRole, type ServerMessage } from '@hive/contracts';
import { forbidden, sm } from '../../sdk.ts';

export interface PayerDecision {
  by: { userId: Id; role: OrgRole | null };
  payerId: Id;
  starterId?: Id;
  resumes: boolean;
  refusal: ServerMessage;
}

export function assertMayDecidePaidWork({ by, payerId, starterId, resumes, refusal }: PayerDecision): void {
  if (by.userId === payerId) return;
  if (by.userId !== starterId && !(by.role && roleAtLeast(by.role, 'admin'))) throw forbidden(refusal);
  if (resumes) throw forbidden(sm('onlyPayerContinues'));
}

export function assertMayDecidePause(by: PayerDecision['by'], pause: LimitPause, action: LimitPauseAction): void {
  const resumes = action === 'continue' || action === 'after_reset';
  if (pause.reason === 'flow_budget') assertMayDecidePaidWork({ by, payerId: pause.payerId, resumes, refusal: sm('flowBudgetPayerOrAdmin') });
  else assertMayDecidePaidWork({ by, payerId: pause.payerId, starterId: pause.actingUserId, resumes, refusal: sm('decisionBelongsPersonWhoStartedAgent') });
}
