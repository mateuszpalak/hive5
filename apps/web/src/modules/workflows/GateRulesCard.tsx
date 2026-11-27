import { Bot, CheckCircle2, CircleDashed, RefreshCw, ShieldAlert, ShieldCheck, XCircle } from 'lucide-react';
import type { GateRequirementState } from '@hive/contracts';
import { Badge, Button, cn } from '@/ui';
import { cardHeadline, orderedRequirements, SOURCE_LABEL, STATE_LABEL, STATE_TONE } from './gate-logic';
import type { AgentOpinion, Approval, ChecklistItem, GateCard, GateCardRequirement } from './types';

/**
 * Rules card of a gate (PLAN §15.1 p.12): every requirement with its state and where the rule
 * comes from (organizacja / projekt / workflow). The gate stays blocked until all are green.
 * Criteria items can be ticked in place by people who decide on the gate.
 */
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
    <section aria-label="Karta reguł bramki" className={cn('rounded-lg border', green ? 'border-success/40 bg-success-soft/40' : 'border-border bg-surface-2/40')}>
      <header className="flex items-center gap-2 border-b border-border/70 px-3 py-2">
        {green ? <ShieldCheck className="size-4 shrink-0 text-success" /> : <ShieldAlert className="size-4 shrink-0 text-warning" />}
        <span className="min-w-0 flex-1 text-sm font-medium">{cardHeadline(card, status)}</span>
        {onRefresh && status === 'pending' && (
          <Button size="icon-sm" variant="ghost" aria-label="Sprawdź ponownie" title="Sprawdź ponownie (np. stan CI)" loading={refreshing} onClick={onRefresh} icon={<RefreshCw className="size-3.5" />} />
        )}
      </header>
      <ul className="divide-y divide-border/60">
        {requirements.map((r) => (
          <RequirementRow
            key={r.id}
            req={r}
            compact={compact}
            {...(r.kind === 'criteria' ? criteriaProps(r, checklist, canTick && status === 'pending', ticking, onTick) : {})}
          />
        ))}
      </ul>
    </section>
  );
}

function criteriaProps(r: GateCardRequirement, checklist: ChecklistItem[], canTick: boolean, ticking: boolean, onTick?: (itemId: string, checked: boolean) => void) {
  const itemId = r.id.replace(/^criteria:/, '');
  const item = checklist.find((c) => c.id === itemId);
  if (!item || !onTick || !canTick) return {};
  return { checkbox: { checked: !!item.checkedBy, disabled: ticking, onChange: (checked: boolean) => onTick(itemId, checked) } };
}

const ICON: Record<GateRequirementState, typeof CheckCircle2> = { met: CheckCircle2, pending: CircleDashed, failed: XCircle };
const ICON_CLASS: Record<GateRequirementState, string> = { met: 'text-success', pending: 'text-warning', failed: 'text-danger' };

function RequirementRow({
  req,
  compact,
  checkbox,
}: {
  req: GateCardRequirement;
  compact: boolean;
  checkbox?: { checked: boolean; disabled: boolean; onChange: (checked: boolean) => void };
}) {
  const Icon = req.kind === 'no_agent_substitute' ? Bot : ICON[req.state];
  return (
    <li className="flex items-start gap-2 px-3 py-2" data-state={req.state} data-requirement={req.id}>
      {checkbox ? (
        <input
          type="checkbox"
          className="mt-0.5 size-4 shrink-0 accent-accent"
          checked={checkbox.checked}
          disabled={checkbox.disabled}
          onChange={(e) => checkbox.onChange(e.target.checked)}
          aria-label={`Potwierdź kryterium: ${req.label}`}
        />
      ) : (
        <Icon className={cn('mt-0.5 size-4 shrink-0', ICON_CLASS[req.state])} aria-hidden />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm">{req.kind === 'criteria' ? `Kryterium: ${req.label}` : req.label}</span>
          <span className="sr-only">— {STATE_LABEL[req.state]}</span>
        </div>
        {!compact && req.detail && <p className="mt-0.5 text-xs break-words text-muted">{req.detail}</p>}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <Badge tone="neutral" title="Źródło reguły">
          {SOURCE_LABEL[req.source]}
        </Badge>
        {!compact && <Badge tone={STATE_TONE[req.state]}>{STATE_LABEL[req.state]}</Badge>}
      </div>
    </li>
  );
}

/** Agent decisions on a gate — shown, never counted (PLAN §15.1 p.3a). */
export function AgentOpinions({ opinions, memberName }: { opinions: AgentOpinion[]; memberName: (id: string) => string }) {
  if (!opinions.length) return null;
  return (
    <div className="rounded-lg border border-dashed border-border p-2.5">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-subtle">
        <Bot className="size-3.5" />
        Opinie agentów (nie zastępują akceptacji człowieka)
      </div>
      <ul className="mt-1.5 space-y-1.5">
        {opinions.map((o) => (
          <li key={o.agentId} className="text-sm">
            <span className="font-medium">{o.agentName}</span>{' '}
            <span className={o.decision === 'approve' ? 'text-success' : 'text-danger'}>{o.decision === 'approve' ? 'zatwierdził' : 'odrzucił'}</span>
            {o.ownerId && <span className="text-xs text-muted"> · w imieniu właściciela: {memberName(o.ownerId)}</span>}
            {o.comment && <p className="mt-0.5 whitespace-pre-wrap text-muted">„{o.comment}”</p>}
          </li>
        ))}
      </ul>
      <p className="mt-1.5 text-xs text-muted">
To tylko opinia, zapisana w imieniu właściciela agenta — nie jest jego głosem, nigdy nie spełnia wymaganej akceptacji człowieka i nie jest niezależnym review jego pracy.
      </p>
    </div>
  );
}
