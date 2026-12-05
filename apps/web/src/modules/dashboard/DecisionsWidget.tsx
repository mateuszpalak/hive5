import { useId, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import {
  ArrowRight,
  AtSign,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  ClipboardList,
  Eye,
  Gauge,
  FileDiff,
  Handshake,
  KeyRound,
  ListChecks,
  MessageSquare,
  PauseCircle,
  RotateCcw,
  ShieldCheck,
  Waypoints,
  XCircle,
} from 'lucide-react';
import { riskFromRef, type DashboardActivityItem, type DashboardDecision } from '@hive/contracts';
import { api, ModuleSlot } from '@/shell';
import { Badge, Button, cn, HoldButton, ListGroup, ListRow, RiskChips, toast } from '@/ui';
import { relativeTime } from './inbox-logic';
import { actionRequest, DECISION_LABEL, decisionActions, failedRuns, gateDecisionLink, inlineDecisionLabel, splitDecisions, type DecisionAction, type FailedRun } from './logic';
import { dashboardMessages } from './messages';

const DECISION_ICON: Record<DashboardDecision['kind'], ReactNode> = {
  workflow_gate: <ShieldCheck />,
  workflow_review: <Eye />,
  human_task: <ClipboardCheck />,
  tool_approval: <KeyRound />,
  handoff: <Handshake />,
  mention: <AtSign />,
  dm: <MessageSquare />,
  instructions_proposal: <FileDiff />,
  limit_pause: <PauseCircle />,
  chain_brake: <Waypoints />,
  flow_budget: <Gauge />,
  choice: <ListChecks />,
  plan: <ClipboardList />,
};

/** W3: amber marks only what waits for this person; everything else is a neutral surface */
const WARN_TEXT = 'text-waiting-ink';

// D69 / D70: rows of a quiet card, the hover overlay, a neutral 32 px icon tile (`card-quiet-icon`)
const ROW = 'flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 transition-colors duration-(--motion-exit) hover:bg-hover motion-reduce:transition-none';
const ICON = 'card-quiet-icon';

/**
 * The heart of the page. The hero holds only what needs the viewer's decision (gates, reviews,
 * workflow tasks, tool approvals for agents, handoffs) plus failed workflow runs with their next
 * step. Mentions and DMs are worth reading, not deciding: they sit below in a quiet "To read".
 */
export function DecisionsWidget({ decisions, activity, onOpenInbox }: { decisions: DashboardDecision[]; activity: DashboardActivityItem[]; onOpenInbox?: () => void }) {
  const { decide, read } = splitDecisions(decisions);
  const failed = failedRuns(activity);
  return (
    <div className="space-y-4">
      <DecisionHero decide={decide} failed={failed} />
      {read.length > 0 && <ToRead items={read} onOpenInbox={onOpenInbox} />}
    </div>
  );
}

function DecisionHero({ decide, failed }: { decide: DashboardDecision[]; failed: FailedRun[] }) {
  const { t } = dashboardMessages.useT();
  const n = decide.length;
  const f = failed.length;
  if (n === 0 && f === 0) {
    return (
      <section aria-labelledby="dash-decisions" className="card-quiet flex items-center gap-3 px-4 py-3">
        <span className="card-quiet-icon" aria-hidden>
          <CheckCircle2 className="text-success" />
        </span>
        <div className="min-w-0">
          <h2 id="dash-decisions" className="text-sm font-semibold">
            {t('decisions.nothingTitle')}
          </h2>
          <p className="text-sm text-muted">{t('decisions.nothingHint')}</p>
        </div>
      </section>
    );
  }
  const failNote = t('decisions.failNote', { count: f });
  return (
    // the quiet card (D70): no shadow, no tinted tile; how many wait is a chip (amber only for "waits for you", D15)
    <section aria-labelledby="dash-decisions" className="card-quiet overflow-hidden">
      <div className="flex items-start gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 id="dash-decisions" className="flex flex-wrap items-center gap-2 text-base leading-tight font-semibold text-balance">
            {n > 0 ? t('decisions.needsYou') : t('decisions.needsFix')}
            <Badge tone={n > 0 ? 'waiting' : 'danger'} className="tabular-nums" aria-hidden>
              {n > 0 ? (n > 99 ? '99+' : n) : f}
            </Badge>
            <span className="sr-only"> ({n > 0 ? n : f})</span>
          </h2>
          <p className="mt-0.5 text-sm text-muted">
            {n > 0 ? (
              <>
                {t('decisions.waiting', { count: n })}
                <span className="hidden sm:inline">{t('decisions.waitingKinds')}</span>
                {f > 0 ? <> · {failNote}</> : '.'}
              </>
            ) : (
              t('decisions.noneButFailed', { count: f })
            )}
          </p>
        </div>
      </div>
      <ul className="divide-y divide-border-faint border-t border-border-faint">
        {decide.map((d) => (
          <DecisionRow key={d.key} d={d} />
        ))}
        {failed.map((r) => (
          <FailedRunRow key={r.key} r={r} />
        ))}
      </ul>
    </section>
  );
}

const URGENT_KINDS: DashboardDecision['kind'][] = ['handoff', 'tool_approval', 'workflow_gate', 'limit_pause', 'chain_brake', 'plan', 'flow_budget'];

function DecisionRow({ d }: { d: DashboardDecision }) {
  const { t } = dashboardMessages.useT();
  const qc = useQueryClient();
  const router = useRouter();
  const act = useMutation({
    mutationFn: async (action: DecisionAction['id']) => {
      const req = actionRequest(d, action);
      if (!req) throw new Error(t('decisions.notFromDashboard'));
      return api.post(req.path, req.body);
    },
    onSuccess: (_r, action) => {
      toast.success(action === 'reject' || action === 'decline' ? t('rejected') : action === 'stop' ? t('decisions.stopped') : t('decisionSaved'));
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (err) => toast.error(t('failed'), { description: (err as Error).message }),
  });
  const urgent = URGENT_KINDS.includes(d.kind);
  const actions = decisionActions(d);
  const gateLink = gateDecisionLink(d);
  // choice and plan cards are answered in full by their module's card (`dashboard.decision`), unfolded under the row
  const inline = inlineDecisionLabel(d.kind);
  const [open, setOpen] = useState(false);
  const panelId = useId();
  // agent tool approvals: the same risk chips and hold-to-confirm as the chat card (idea F2)
  const risk = d.kind === 'tool_approval' ? riskFromRef(d.ref) : null;
  return (
    <li className={ROW}>
      <span className={ICON} aria-hidden>
        {DECISION_ICON[d.kind]}
      </span>
      <div className="min-w-0 flex-1 basis-48">
        <p className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium">{d.title}</span>
          {d.kind === 'workflow_gate' && d.ref['rulesTotal'] && (
            <Badge className="shrink-0" tone={d.ref['rulesSatisfied'] === 'true' ? 'success' : 'neutral'} title={t('decisions.gateRules')}>
              {t('decisions.rules', { met: d.ref['rulesMet'] ?? '', total: d.ref['rulesTotal'] })}
            </Badge>
          )}
        </p>
        <RiskChips risk={risk} className="mt-1" />
        <p className="mt-0.5 truncate text-xs text-muted">
          <span className={cn('font-medium', urgent ? WARN_TEXT : 'text-fg/80')}>{DECISION_LABEL[d.kind]}</span>
          {[d.from, d.detail, relativeTime(d.createdAt)].filter(Boolean).map((part, i) => (
            <span key={i}> · {part}</span>
          ))}
        </p>
      </div>
      <div className="flex w-full flex-wrap justify-end gap-1.5 sm:w-auto">
        {actions.map((a) =>
          a.id === 'approve' && risk?.level === 'high' ? (
            <HoldButton
              key={a.id}
              loading={act.isPending && act.variables === a.id}
              disabled={act.isPending}
              hint={t('decisions.holdHint')}
              confirmLabel={t('decisions.holdConfirm')}
              onConfirm={() => act.mutate(a.id)}
            >
              {t('decisions.hold')}
            </HoldButton>
          ) : (
            <Button
              key={a.id}
              size="sm"
              variant={a.tone === 'primary' ? 'primary' : 'ghost'}
              loading={act.isPending && act.variables === a.id}
              disabled={act.isPending}
              onClick={() => act.mutate(a.id)}
            >
              {a.label}
            </Button>
          ),
        )}
        {inline && (
          <Button
            size="sm"
            variant="primary"
            aria-expanded={open}
            aria-controls={panelId}
            icon={<ChevronDown className={cn('size-4 transition-transform motion-reduce:transition-none', open && 'rotate-180')} />}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? t('decision.collapse') : inline}
          </Button>
        )}
        <Button size="sm" variant={actions.length || inline ? 'outline' : 'primary'} icon={<ArrowRight className="size-4" />} onClick={() => router.history.push(gateLink ?? d.link)}>
          {gateLink ? t('openAndDecide') : t('open')}
        </Button>
      </div>
      {inline && open && (
        <div id={panelId} className="w-full min-w-0">
          <ModuleSlot name="dashboard.decision" props={{ decision: d, onDecided: () => void qc.invalidateQueries({ queryKey: ['dashboard'] }) }} />
        </div>
      )}
    </li>
  );
}

/** A failed run with its next step: connect the missing Claude account, or run it again. */
function FailedRunRow({ r }: { r: FailedRun }) {
  const { t } = dashboardMessages.useT();
  const qc = useQueryClient();
  const router = useRouter();
  const retry = useMutation({
    mutationFn: () => api.post(`/api/workflows/runs/${r.runId}/retry`, {}),
    onSuccess: () => {
      toast.success(t('decisions.retried'));
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (err) => toast.error(t('decisions.retryFailed'), { description: (err as Error).message }),
  });
  const connect = r.next === 'connect-claude';
  return (
    <li className={ROW}>
      <span className={ICON} aria-hidden>
        <XCircle className="text-danger" />
      </span>
      <div className="min-w-0 flex-1 basis-48">
        <p className="truncate text-sm font-medium">{r.workflow}</p>
        <p className="mt-0.5 truncate text-xs text-muted" title={r.error ?? undefined}>
          <span className="font-medium text-danger">{t('decisions.failedRun')}</span>
          {[r.error, relativeTime(r.at)].filter(Boolean).map((part, i) => (
            <span key={i}> · {part}</span>
          ))}
        </p>
      </div>
      <div className="flex w-full flex-wrap justify-end gap-1.5 sm:w-auto">
        {connect && (
          <Button size="sm" variant="primary" onClick={() => router.history.push('/settings?tab=ai-accounts')}>
            {t('connectClaude')}
          </Button>
        )}
        <Button size="sm" variant={connect ? 'ghost' : 'primary'} icon={<RotateCcw className="size-4" />} loading={retry.isPending} onClick={() => retry.mutate()}>
          {t('decisions.runAgain')}
        </Button>
        <Button size="sm" variant="outline" icon={<ArrowRight className="size-4" />} onClick={() => router.history.push(r.link)}>
          {t('open')}
        </Button>
      </div>
    </li>
  );
}

/** Mentions and DMs: a quiet list, worth reading, not a decision. */
function ToRead({ items, onOpenInbox }: { items: DashboardDecision[]; onOpenInbox: (() => void) | undefined }) {
  const { t } = dashboardMessages.useT();
  const router = useRouter();
  const shown = items.slice(0, 4);
  const rest = items.length - shown.length;
  return (
    // a grouped list (D69): worth reading, not a decision
    <section aria-labelledby="dash-read" className="space-y-2">
      <div className="flex min-h-control-sm items-baseline gap-2">
        <h2 id="dash-read" className="text-sm font-semibold">
          {t('decisions.toRead')}
        </h2>
        <span className="text-xs text-muted tabular-nums">{items.length}</span>
        <button
          type="button"
          onClick={() => (onOpenInbox ? onOpenInbox() : router.history.push('/chat'))}
          className="ml-auto rounded text-xs font-medium text-muted underline-offset-4 hover:text-fg hover:underline"
        >
          {rest > 0 ? t(onOpenInbox ? 'decisions.moreInInbox' : 'decisions.moreInChat', { count: rest }) : onOpenInbox ? t('decisions.openInbox') : t('decisions.openChat')}
        </button>
      </div>
      <ListGroup>
        {shown.map((d) => (
          <ListRow
            key={d.key}
            className="min-h-10 py-1.5"
            onClick={() => router.history.push(d.link)}
            leading={
              <span className="text-subtle [&>svg]:size-4" aria-hidden>
                {DECISION_ICON[d.kind]}
              </span>
            }
            title={
              <span className="font-normal">
                <span>{d.title}</span>
                {d.detail && <span className="text-muted">: {d.detail}</span>}
              </span>
            }
            meta={<span className="tabular-nums">{relativeTime(d.createdAt)}</span>}
          />
        ))}
      </ListGroup>
    </section>
  );
}
