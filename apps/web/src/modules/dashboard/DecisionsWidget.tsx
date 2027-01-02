import { useId, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import {
  AtSign,
  Check,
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
import { api, ModuleSlot, useAgentList } from '@/shell';
import { Avatar, Badge, Button, cn, Collapse, HoldButton, Menu, RiskChips, RollingNumber, toast, type MenuItem } from '@/ui';
import { useDecidedRows, type DecidedRow } from './decided-rows';
import { homeMessages } from './home.messages';
import { HOME_LIST, HomeEmpty, HomeSection } from './HomeSection';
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

const ROW = 'flex min-h-16 flex-wrap items-center gap-x-3.5 gap-y-2.5 px-4 py-3';
const ICON = 'grid size-10 shrink-0 place-items-center rounded-lg bg-fill text-muted [&>svg]:size-5';
const MESSAGES_SHOWN = 4;
const ACTIONS = 'ml-auto flex max-w-full flex-wrap items-center justify-end gap-1.5';

export function DecisionsWidget({ decisions, activity }: { decisions: DashboardDecision[]; activity: DashboardActivityItem[] }) {
  const { decide, read } = splitDecisions(decisions);
  const failed = failedRuns(activity);
  return <NeedsYou decide={decide} failed={failed} messages={read} />;
}

export function needsSummary(waiting: number, failed: number): string {
  const { t } = homeMessages;
  return [waiting > 0 ? t('needs.count', { count: waiting }) : null, failed > 0 ? t('needs.failed', { count: failed }) : null].filter(Boolean).join(', ');
}

function NeedsYou({ decide, failed, messages }: { decide: DashboardDecision[]; failed: FailedRun[]; messages: DashboardDecision[] }) {
  const { t } = homeMessages.useT();
  const { rows, waitingCount: n, confirm } = useDecidedRows(decide);
  const f = failed.length;
  const summary = needsSummary(n, f);
  const list =
    rows.length + f + messages.length === 0 ? (
      <HomeEmpty>{t('needs.nothing')}</HomeEmpty>
    ) : (
      <ul className={HOME_LIST}>
        {rows.map(({ decision, decided }) => (
          <DecisionRow key={decision.key} d={decision} decided={decided} onConfirm={(said) => void confirm(decision, said)} />
        ))}
        {failed.map((r) => (
          <FailedRunRow key={r.key} r={r} />
        ))}
        <MessageRows items={messages} />
      </ul>
    );
  return (
    <HomeSection
      title={t('needs.title')}
      extra={
        <>
          {n > 0 && (
            <Badge tone="waiting" dot={false} className="font-mono" aria-hidden>
              <RollingNumber value={n} label={n > 99 ? '99+' : String(n)} />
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

const saidAfter = (action: DecisionAction['id']): string => {
  const { t } = dashboardMessages;
  switch (action) {
    case 'approve':
      return t('decided.approved');
    case 'accept':
      return t('decided.accepted');
    case 'complete':
      return t('decided.completed');
    case 'reject':
    case 'decline':
      return t('rejected');
    case 'stop':
      return t('decisions.stopped');
    case 'continue':
    case 'after_reset':
    case 'end':
      return t('decisionSaved');
  }
};

function useDecide(d: DashboardDecision, onConfirm?: (said: string) => void) {
  const { t } = dashboardMessages.useT();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (action: DecisionAction['id']) => {
      const req = actionRequest(d, action);
      if (!req) throw new Error(t('decisions.notFromDashboard'));
      return api.post(req.path, req.body);
    },
    onSuccess: (_r, action) => {
      if (onConfirm) return onConfirm(saidAfter(action));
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

const FROM_A_PERSON: ReadonlySet<DashboardDecision['kind']> = new Set(['mention', 'dm', 'handoff']);

function DecisionFace({ d }: { d: DashboardDecision }) {
  const agents = useAgentList().data;
  const agent = FROM_A_PERSON.has(d.kind) ? undefined : agents?.find((a) => a.name === d.from);
  if (agent) return <Avatar kind="agent" name="" src={agent.avatar} slug={agent.slug} size="lg" />;
  return (
    <span className={ICON} aria-hidden>
      {DECISION_ICON[d.kind]}
    </span>
  );
}

export interface DecisionRowChoice {
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
}

function DecidedNote({ said }: { said: string }) {
  return (
    <p role="status" className="ml-auto flex min-h-control-sm animate-rise-in items-center gap-1.5 text-sm font-medium text-ink motion-reduce:animate-none">
      <Check className="size-4 text-muted" aria-hidden />
      {said}
    </p>
  );
}

export function DecisionRow({ d, choice, decided = null, onConfirm }: { d: DashboardDecision; choice?: DecisionRowChoice; decided?: DecidedRow | null; onConfirm?: (said: string) => void }) {
  const { t } = dashboardMessages.useT();
  const qc = useQueryClient();
  const router = useRouter();
  const act = useDecide(d, onConfirm);
  const [first, ...rest] = decisionActions(d);
  const gateLink = gateDecisionLink(d);
  const inline = inlineDecisionLabel(d.kind);
  const actionsInSlot = hasActionsInSlot(d);
  const onDecided = () => (onConfirm ? onConfirm(t('decisionSaved')) : void qc.invalidateQueries({ queryKey: ['dashboard'] }));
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
    <li>
      <Collapse open={!decided?.folding} className={cn(ROW, choice && 'relative', choice?.selected && 'bg-selected')}>
        <DecisionFace d={d} />
        <div className="min-w-0 flex-1 basis-48">
          <p className="flex min-w-0 items-center gap-2">
            {choice ? (
              <button
                type="button"
                data-needs-row={d.key}
                aria-current={choice.selected || undefined}
                onClick={choice.onSelect}
                className="line-clamp-2 min-w-0 text-left text-base font-medium outline-none after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-honey"
              >
                {d.title}
              </button>
            ) : (
              <span className="line-clamp-2 min-w-0 text-base font-medium">{d.title}</span>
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
        {decided ? (
          <DecidedNote said={decided.said} />
        ) : (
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
        )}
        {inline && open && !decided && (
          <div id={panelId} className={cn('w-full min-w-0 pb-1', choice && 'relative')}>
            <ModuleSlot name="dashboard.decision" props={{ decision: d, onDecided }} />
          </div>
        )}
      </Collapse>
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
        <p className="truncate text-base font-medium">{r.workflow}</p>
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

function MessageRow({ d }: { d: DashboardDecision }) {
  const router = useRouter();
  return (
    <li className={ROW}>
      <DecisionFace d={d} />
      <div className="min-w-0 flex-1 basis-48">
        <p className="truncate text-base font-medium">{d.title}</p>
        <p className="mt-0.5 truncate text-small text-muted">{[d.detail, relativeTime(d.createdAt)].filter(Boolean).join(' · ')}</p>
      </div>
      <div className={ACTIONS}>
        <Button size="sm" variant="secondary" onClick={() => router.history.push(d.link)}>
          {homeMessages.t('needs.reply')}
        </Button>
      </div>
    </li>
  );
}

function MessageRows({ items }: { items: DashboardDecision[] }) {
  const { t } = dashboardMessages.useT();
  const router = useRouter();
  const rest = items.length - MESSAGES_SHOWN;
  return (
    <>
      {items.slice(0, MESSAGES_SHOWN).map((d) => (
        <MessageRow key={d.key} d={d} />
      ))}
      {rest > 0 && (
        <li>
          <button
            type="button"
            onClick={() => router.history.push('/chat')}
            className="flex min-h-control-lg w-full items-center px-4 text-left text-small font-medium text-muted hover:bg-selected hover:text-ink pointer-coarse:min-h-11"
          >
            {t('decisions.moreInChat', { count: rest })}
          </button>
        </li>
      )}
    </>
  );
}

export function ToRead({ items }: { items: DashboardDecision[] }) {
  const { t } = dashboardMessages.useT();
  return (
    <HomeSection title={t('decisions.toRead')} extra={<span className="text-sm text-muted">{items.length}</span>}>
      <ul className={HOME_LIST}>
        <MessageRows items={items} />
      </ul>
    </HomeSection>
  );
}
