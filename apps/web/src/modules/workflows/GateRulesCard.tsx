import { CheckCircle2, ChevronRight, Clock, RefreshCw, ShieldAlert, ShieldCheck, XCircle } from 'lucide-react';
import type { GateRequirementState } from '@hive/contracts';
import { useAgentList } from '@/shell';
import { Avatar, Button, cn } from '@/ui';
import { cardHeadline, orderedRequirements, SOURCE_LABEL, STATE_LABEL } from './gate-logic';
import type { AgentOpinion, Approval, ChecklistItem, GateCard, GateRequirement } from './types';
import { workflowsMessages } from './messages';

const { t } = workflowsMessages;

export function GateRulesCard({
  card,
  status,
  checklist = [],
  canTick = false,
  onTick,
  ticking = false,
  onRefresh,
  refreshing = false,
  compact = false,
}: {
  card: GateCard;
  status: Approval['status'];
  checklist?: ChecklistItem[];
  canTick?: boolean;
  onTick?: (itemId: string, checked: boolean) => void;
  ticking?: boolean;
  onRefresh?: () => void;
  refreshing?: boolean;
  compact?: boolean;
}) {
  const green = card.satisfied || status === 'approved';
  const requirements = orderedRequirements(card);
  return (
    <section aria-label={t('gateRulesCard')}>
      <header className="flex min-h-control-md items-center gap-2 pb-1">
        {green ? <ShieldCheck className="size-4 shrink-0 text-done" aria-hidden /> : <ShieldAlert className="size-4 shrink-0 text-muted" aria-hidden />}
        <span className="min-w-0 flex-1 text-sm font-medium">{cardHeadline(card, status)}</span>
        {onRefresh && status === 'pending' && (
          <Button size="icon-sm" variant="ghost" aria-label={t('checkAgain')} title={t('checkAgainEGCi')} loading={refreshing} onClick={onRefresh} icon={<RefreshCw className="size-3.5" />} />
        )}
      </header>
      <ul>
        {requirements.map((r) => (
          <RequirementRow key={r.id} req={r} compact={compact} {...(r.kind === 'criteria' ? criteriaProps(r, checklist, canTick && status === 'pending', ticking, onTick) : {})} />
        ))}
      </ul>
    </section>
  );
}

function criteriaProps(r: GateRequirement, checklist: ChecklistItem[], canTick: boolean, ticking: boolean, onTick?: (itemId: string, checked: boolean) => void) {
  const itemId = r.id.replace(/^criteria:/, '');
  const item = checklist.find((c) => c.id === itemId);
  if (!item || !onTick || !canTick) return {};
  return { checkbox: { checked: !!item.checkedBy, disabled: ticking, onChange: (checked: boolean) => onTick(itemId, checked) } };
}

const ICON: Record<GateRequirementState, typeof CheckCircle2> = { met: CheckCircle2, pending: Clock, failed: XCircle };
const ICON_CLASS: Record<GateRequirementState, string> = { met: 'text-done', pending: 'text-muted', failed: 'text-danger' };

const STATE_CLASS: Record<GateRequirementState, string> = { met: 'text-muted', pending: 'text-ink', failed: 'text-danger' };

function RequirementRow({ req, compact, checkbox }: { req: GateRequirement; compact: boolean; checkbox?: { checked: boolean; disabled: boolean; onChange: (checked: boolean) => void } }) {
  const Icon = ICON[req.state];
  const name = req.kind === 'criteria' ? t('criterion', { label: req.label }) : req.label;
  const origin = `${t('ruleSource')}: ${SOURCE_LABEL[req.source]}`;
  return (
    <li className="flex items-start gap-2.5 border-t border-line" data-state={req.state} data-requirement={req.id}>
      {checkbox ? (
        <input
          type="checkbox"
          className="mt-2.5 size-4 shrink-0 accent-accent"
          checked={checkbox.checked}
          disabled={checkbox.disabled}
          onChange={(e) => checkbox.onChange(e.target.checked)}
          aria-label={t('confirmCriterion', { label: req.label })}
        />
      ) : (
        <Icon className={cn('mt-2.5 size-3.5 shrink-0', ICON_CLASS[req.state])} aria-hidden />
      )}
      {compact || req.state === 'met' ? (
        <details className="group/rule min-w-0 flex-1">
          <summary className="flex cursor-pointer list-none items-start gap-2 rounded-sm py-2 text-sm focus-visible:outline-2 focus-visible:outline-honey pointer-coarse:min-h-touch [&::-webkit-details-marker]:hidden">
            <span className="min-w-0 flex-1">
              {name}
              {req.state === 'met' ? <span className="sr-only">, {STATE_LABEL.met}</span> : <span className={cn('block text-xs font-medium', STATE_CLASS[req.state])}>{STATE_LABEL[req.state]}</span>}
            </span>
            <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-subtle transition-transform group-open/rule:rotate-90 motion-reduce:transition-none" aria-hidden />
          </summary>
          <div className="pb-2 text-xs break-words text-muted">
            {req.detail && <p>{req.detail}</p>}
            <p>{origin}</p>
          </div>
        </details>
      ) : (
        <div className="min-w-0 flex-1 py-2">
          <p className="text-sm font-medium">{name}</p>
          <p className="mt-0.5 text-xs break-words text-muted">
            <span className={cn('font-medium', STATE_CLASS[req.state])}>{STATE_LABEL[req.state]}</span>
            {req.detail && <> · {req.detail}</>}
          </p>
          <p className="text-xs text-muted">{origin}</p>
        </div>
      )}
    </li>
  );
}

export function AgentOpinions({ opinions, memberName }: { opinions: AgentOpinion[]; memberName: (id: string) => string }) {
  const agents = useAgentList().data;
  if (!opinions.length) return null;
  return (
    <div>
      <h3 className="text-sm font-medium text-ink">{t('agentOpinionsTheyDoNot')}</h3>
      <ul className="mt-2 space-y-1.5">
        {opinions.map((o) => (
          <li key={o.agentId} className="rounded-md border border-line bg-bg px-2.5 py-2 text-sm">
            <div className="flex items-center gap-2">
              <Avatar kind="agent" name={o.agentName} slug={agents?.find((a) => a.id === o.agentId)?.slug ?? null} size="xs" />
              <span className="min-w-0 flex-1 truncate font-medium">{o.agentName}</span>
              <span className={cn('shrink-0 text-xs', o.decision === 'approve' ? 'text-muted' : 'text-danger')}>{o.decision === 'approve' ? t('approved3') : t('rejected3')}</span>
            </div>
            {o.ownerId && <div className="mt-0.5 text-xs text-muted">{t('onBehalfOfTheOwner', { memberName: memberName(o.ownerId) })}</div>}
            {o.comment && <p className="mt-1 text-small whitespace-pre-wrap text-muted">{t('text', { comment: o.comment })}</p>}
          </li>
        ))}
      </ul>
      <p className="mt-1.5 text-xs text-muted">{t('thisIsOnlyAnOpinion')}</p>
    </div>
  );
}
