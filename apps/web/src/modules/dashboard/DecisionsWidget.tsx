import { useId, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import {
  AtSign,
  ChevronDown,
  ClipboardCheck,
  ClipboardList,
  Eye,
  FileDiff,
  Gauge,
  GitCompare,
  GitFork,
  GitPullRequest,
  Handshake,
  KeyRound,
  ListChecks,
  MessageSquare,
  MoreHorizontal,
  OctagonPause,
  PauseCircle,
  ShieldCheck,
  TrendingUp,
  Waypoints,
  XCircle,
} from 'lucide-react';
import { blockedWork, riskFromRef, type ApprovalRisk, type DashboardActivityItem, type DashboardDecision, errorMessage } from '@hive/contracts';
import { api, ModuleSlot } from '@/shell';
import { Badge, Button, cn, HoldButton, Menu, RiskChips, toast, type MenuItem } from '@/ui';
import { homeMessages } from './home.messages';
import { HomeEmpty, HomeSection } from './HomeSection';
import { relativeTime } from './inbox-logic';
import { hasActionsInSlot, actionRequest, DECISION_LABEL, decisionActions, failedRuns, gateDecisionLink, inlineDecisionLabel, splitDecisions, type DecisionAction, type FailedRun } from './logic';
import { dashboardMessages } from './messages';
import { needsMessages } from './needs/messages';

export const DECISION_ICON: Record<DashboardDecision['kind'], ReactNode> = {
  workflow_gate: <ShieldCheck />,
  workflow_review: <Eye />,
  workflow_blocked: <OctagonPause />,
  deploy_regression: <TrendingUp />,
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
  pr_fix: <GitPullRequest />,
  work_stream: <GitFork />,
  result_review: <GitCompare />,
};

const URGENT_KINDS: DashboardDecision['kind'][] = ['handoff', 'tool_approval', 'workflow_gate', 'workflow_blocked', 'deploy_regression', 'limit_pause', 'chain_brake', 'plan', 'flow_budget'];

const ROW = 'flex min-h-13 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line py-2.5';
const ICON = 'grid size-4 shrink-0 place-items-center text-muted [&>svg]:size-4';
const ACTIONS = 'ml-auto flex max-w-full flex-wrap items-center justify-end gap-1.5';

export function DecisionsWidget({ decisions, activity }: { decisions: DashboardDecision[]; activity: DashboardActivityItem[] }) {
  const { decide, read } = splitDecisions(decisions);
  const failed = failedRuns(activity);
  return (
    <div className="flex flex-col gap-7">
      <NeedsYou decide={decide} failed={failed} />
      {read.length > 0 && <ToRead items={read} />}
    </div>
  );
}

export function needsSummary(waiting: number, failed: number): string {
  const { t } = homeMessages;
  return [waiting > 0 ? t('needs.count', { count: waiting }) : null, failed > 0 ? t('needs.failed', { count: failed }) : null].filter(Boolean).join(', ');
}

function NeedsYou({ decide, failed }: { decide: DashboardDecision[]; failed: FailedRun[] }) {
  const { t } = homeMessages.useT();
  const n = decide.length;
  const f = failed.length;
  const summary = needsSummary(n, f);
  const list =
    n === 0 && f === 0 ? (
      <HomeEmpty>{t('needs.nothing')}</HomeEmpty>
    ) : (
      <ul>
        {decide.map((d) => (
          <DecisionRow key={d.key} d={d} />
        ))}
        {failed.map((r) => (
          <FailedRunRow key={r.key} r={r} />
        ))}
      </ul>
    );
  return (
    <HomeSection
      title={t('needs.title')}
      extra={
        <>
          {n > 0 && (
            <Badge tone="waiting" dot={false} className="font-mono" aria-hidden>
              {n > 99 ? '99+' : n}
            </Badge>
          )}
          {f > 0 && (
            <Badge tone="danger" className="font-mono" aria-hidden>
              {f}
            </Badge>
          )}
          {summary && <span className="sr-only">{summary}</span>}
        </>
      }
    >
      {list}
    </HomeSection>
  );
}

function MoreActions({ title, items }: { title: string; items: MenuItem[] }) {
  if (items.length === 0) return null;
  return (
    <Menu
      align="end"
      items={items}
      trigger={(p) => (
        <Button {...p} ref={p.ref as never} size="icon-sm" variant="ghost" aria-label={homeMessages.t('needs.moreActions', { title })} title={dashboardMessages.t('more')}>
          <MoreHorizontal className="size-4" />
        </Button>
      )}
    />
  );
}

function useDecide(d: DashboardDecision) {
  const { t } = dashboardMessages.useT();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (action: DecisionAction['id']) => {
      const req = actionRequest(d, action);
      if (!req) throw new Error(t('decisions.notFromDashboard'));
      return api.post(req.path, req.body);
    },
    onSuccess: (_r, action) => {
      toast.success(action === 'reject' || action === 'decline' ? t('rejected') : action === 'stop' ? t('decisions.stopped') : t('decisionSaved'));
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (err) => toast.error(t('failed'), { description: errorMessage(err) }),
  });
}

function PrimaryAction({ action, risk, pending, disabled, onAct }: { action: DecisionAction; risk: ApprovalRisk | null; pending: boolean; disabled: boolean; onAct: () => void }) {
  const { t } = dashboardMessages.useT();
  if (action.id === 'approve' && risk?.level === 'high') {
    return (
      <HoldButton loading={pending} disabled={disabled} hint={t('decisions.holdHint')} confirmLabel={t('decisions.holdConfirm')} onConfirm={onAct}>
        {t('decisions.hold')}
      </HoldButton>
    );
  }
  return (
    <Button size="sm" variant={action.id === 'approve' ? 'primary' : 'secondary'} loading={pending} disabled={disabled} onClick={onAct}>
      {action.label}
    </Button>
  );
}

export function blockedWorkLabel(d: Pick<DashboardDecision, 'kind' | 'blocks'>): string | null {
  const stepsBehind = blockedWork(d) - 1;
  return stepsBehind > 0 ? needsMessages.t('stepsBehind', { count: stepsBehind }) : null;
}

function DecisionMeta({ d }: { d: DashboardDecision }) {
  const urgent = URGENT_KINDS.includes(d.kind);
  return (
    <p className="mt-0.5 truncate text-small text-muted">
      <span className={cn('font-medium', urgent ? 'text-on-waiting' : 'text-ink/80')}>{DECISION_LABEL[d.kind]}</span>
      {[blockedWorkLabel(d), d.from, d.detail, relativeTime(d.createdAt)].filter(Boolean).map((part, i) => (
        <span key={i}> · {part}</span>
      ))}
    </p>
  );
}

export interface DecisionRowChoice {
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
}

export function DecisionRow({ d, choice }: { d: DashboardDecision; choice?: DecisionRowChoice }) {
  const { t } = dashboardMessages.useT();
  const qc = useQueryClient();
  const router = useRouter();
  const act = useDecide(d);
  const [first, ...rest] = decisionActions(d);
  const gateLink = gateDecisionLink(d);
  const inline = inlineDecisionLabel(d.kind);
  const actionsInSlot = hasActionsInSlot(d);
  const onDecided = () => void qc.invalidateQueries({ queryKey: ['dashboard'] });
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const risk = d.kind === 'tool_approval' ? riskFromRef(d.ref) : null;
  const go = choice?.onOpen ?? (() => router.history.push(gateLink ?? d.link));
  const opensFromDetails = choice !== undefined && !first && !actionsInSlot && !inline;
  const openLabel = gateLink ? t('openAndDecide') : t('open');
  const menu: MenuItem[] = [
    ...rest.map((a) => ({ label: a.label, disabled: act.isPending, onSelect: () => act.mutate(a.id) })),
    ...(first || inline || actionsInSlot ? [{ label: openLabel, onSelect: go }] : []),
  ];
  return (
    <li className={cn(ROW, choice && 'relative px-2', choice?.selected && 'bg-selected')}>
      <span className={ICON} aria-hidden>
        {DECISION_ICON[d.kind]}
      </span>
      <div className="min-w-0 flex-1 basis-48">
        <p className="flex min-w-0 items-center gap-2">
          {choice ? (
            <button
              type="button"
              data-needs-row={d.key}
              aria-current={choice.selected || undefined}
              onClick={choice.onSelect}
              className="min-w-0 truncate text-left text-sm outline-none after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-honey"
            >
              {d.title}
            </button>
          ) : (
            <span className="truncate text-sm">{d.title}</span>
          )}
          {d.kind === 'workflow_gate' && d.ref['rulesTotal'] && (
            <Badge className="shrink-0" tone={d.ref['rulesSatisfied'] === 'true' ? 'success' : 'neutral'} title={t('decisions.gateRules')}>
              {t('decisions.rules', { met: d.ref['rulesMet'] ?? '', total: d.ref['rulesTotal'] })}
            </Badge>
          )}
        </p>
        <RiskChips risk={risk} className="mt-1" />
        <DecisionMeta d={d} />
      </div>
      <div className={cn(ACTIONS, actionsInSlot && 'flex-nowrap', choice && 'relative', opensFromDetails && 'hidden')}>
        {opensFromDetails ? null : first ? (
          <PrimaryAction action={first} risk={risk} pending={act.isPending && act.variables === first.id} disabled={act.isPending} onAct={() => act.mutate(first.id)} />
        ) : actionsInSlot ? (
          <ModuleSlot name="dashboard.decision" props={{ decision: d, onDecided }} />
        ) : inline ? (
          <Button
            size="sm"
            variant="secondary"
            aria-expanded={open}
            aria-controls={panelId}
            icon={<ChevronDown className={cn('size-4 transition-transform motion-reduce:transition-none', open && 'rotate-180')} />}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? t('decision.collapse') : inline}
          </Button>
        ) : (
          <Button size="sm" variant="secondary" onClick={go}>
            {openLabel}
          </Button>
        )}
        <MoreActions title={d.title} items={menu} />
      </div>
      {inline && open && (
        <div id={panelId} className={cn('w-full min-w-0 pb-1', choice && 'relative')}>
          <ModuleSlot name="dashboard.decision" props={{ decision: d, onDecided }} />
        </div>
      )}
    </li>
  );
}

export function FailedRunRow({ r }: { r: FailedRun }) {
  const { t } = dashboardMessages.useT();
  const qc = useQueryClient();
  const router = useRouter();
  const retry = useMutation({
    mutationFn: () => api.post(`/api/workflows/runs/${r.runId}/retry`, {}),
    onSuccess: () => {
      toast.success(t('decisions.retried'));
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (err) => toast.error(t('decisions.retryFailed'), { description: errorMessage(err) }),
  });
  const connect = r.next === 'connect-claude';
  const menu: MenuItem[] = [
    ...(connect ? [{ label: t('decisions.runAgain'), disabled: retry.isPending, onSelect: () => retry.mutate() }] : []),
    { label: t('open'), onSelect: () => router.history.push(r.link) },
  ];
  return (
    <li className={ROW}>
      <span className={ICON} aria-hidden>
        <XCircle className="text-danger" />
      </span>
      <div className="min-w-0 flex-1 basis-48">
        <p className="truncate text-sm">{r.workflow}</p>
        <p className="mt-0.5 truncate text-small text-muted" title={r.error ?? undefined}>
          <span className="font-medium text-danger">{t('decisions.failedRun')}</span>
          {[r.error, relativeTime(r.at)].filter(Boolean).map((part, i) => (
            <span key={i}> · {part}</span>
          ))}
        </p>
      </div>
      <div className={ACTIONS}>
        {connect ? (
          <Button size="sm" variant="secondary" onClick={() => router.history.push('/settings?tab=ai-accounts')}>
            {t('connectClaude')}
          </Button>
        ) : (
          <Button size="sm" variant="secondary" loading={retry.isPending} onClick={() => retry.mutate()}>
            {t('decisions.runAgain')}
          </Button>
        )}
        <MoreActions title={r.workflow} items={menu} />
      </div>
    </li>
  );
}

export function ToRead({ items }: { items: DashboardDecision[] }) {
  const { t } = dashboardMessages.useT();
  const router = useRouter();
  const shown = items.slice(0, 4);
  const rest = items.length - shown.length;
  return (
    <HomeSection
      title={t('decisions.toRead')}
      extra={<span className="font-mono text-xs text-muted">{items.length}</span>}
      actions={
        <button type="button" onClick={() => router.history.push('/chat')} className="rounded-xs text-xs font-medium text-muted underline-offset-4 hover:text-ink hover:underline">
          {rest > 0 ? t('decisions.moreInChat', { count: rest }) : t('decisions.openChat')}
        </button>
      }
    >
      <ul>
        {shown.map((d) => (
          <li key={d.key} className="border-b border-line">
            <button
              type="button"
              onClick={() => router.history.push(d.link)}
              className="flex min-h-9 w-full items-center gap-3 rounded-xs py-1.5 text-left text-sm hover:bg-selected pointer-coarse:min-h-11"
            >
              <span className="text-subtle [&>svg]:size-4" aria-hidden>
                {DECISION_ICON[d.kind]}
              </span>
              <span className="min-w-0 flex-1 truncate">
                <span>{d.title}</span>
                {d.detail && <span className="text-muted">: {d.detail}</span>}
              </span>
              <span className="shrink-0 font-mono text-xs text-subtle">{relativeTime(d.createdAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </HomeSection>
  );
}
