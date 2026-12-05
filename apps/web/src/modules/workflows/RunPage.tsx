import '@xyflow/react/dist/style.css';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useParams, useSearch } from '@tanstack/react-router';
import { Background, BackgroundVariant, ReactFlow, ReactFlowProvider, useNodesState, useReactFlow, useViewportStore } from '@xyflow/react';
import { ArrowLeft, Ban, CheckCircle2, ClipboardCheck, ExternalLink, FileText, Pencil, Plus, RotateCcw, SearchCheck, ShieldCheck, XCircle } from 'lucide-react';
import { parseRunnerHold, reviewViewOfStepOutput, type Id, type RunnerHold } from '@hive/contracts';
import { DeviceWaitNotice, HandoffButton, ModelChip, ModuleSlot, ReviewFindingsPanel, slotEntries, useProviderNames, useSession } from '@/shell';
import { Badge, Button, cn, ConfirmDialog, Dialog, EmptyState, Field, FullPageSpinner, Input, ListGroup, ListRow, Markdown, PageHeader, pillClass, Tabs, Textarea, toast } from '@/ui';
import { celebrate } from '@/ui/celebrate';
import { useAddArtifact, useCancelRun, useCatalog, useCompleteHumanTask, useRetryRun, useRetryRunnerHold, useReviewStep, useRunDetail, useSkipReviewer } from './api';
import { celebrationFor, celebrationSnapshot, type CelebrationSnapshot } from './gate-decision';
import { DecisionBox } from './DecisionBox';
import { LongFlowChip } from './LongFlowSettings';
import { AUTHORITY_TEXT, provenanceView } from './gate-logic';
import { GateDecisionCard } from './GateDecision';
import { defaultEdgeOptions, edgeTypes } from './FlowEdge';
import { nodeTypes } from './FlowNode';
import { deviceHoldOf, graphToFlow, latestSteps, type HiveFlowNode } from './graph-utils';
import { formatDateTime, formatDuration, localizeLog, NODE_KIND_META, STEP_STATUS_META, stepStatusMeta } from './meta';
import { RunStatusBadge } from './RunsList';
import { RestrictedRunView } from './RunPrivate';
import { GraphControls, GRAPH_MIN_ZOOM, useFitGraph } from './graph-view';
import type { Artifact, Catalog, RunDetail, RunStep } from './types';
import { workflowsMessages } from './messages';

const { t: tr, rich } = workflowsMessages;

/** Node text is 14px (12px secondary); below this zoom it gets too small to read, so the first view stops here. */
export const READABLE_ZOOM = 0.9;

export function RunPage() {
  const { runId } = useParams({ strict: false }) as { runId: string };
  const search = useSearch({ strict: false }) as { gate?: string };
  const q = useRunDetail(runId);
  const catalog = useCatalog();
  if (q.isLoading) return <FullPageSpinner />;
  if (q.error || !q.data) {
    return (
      <EmptyState
        title={tr('runNotFound')}
        description={(q.error as Error | null)?.message}
        action={
          <Link to="/workflows" search={{ tab: 'runs' } as never} className="text-sm underline">
            {tr('backToRuns')}
          </Link>
        }
      />
    );
  }
  // PLQ-608 (D66): not a participant: existence and status only
  if (q.data.restricted) return <RestrictedRunView detail={q.data} />;
  return (
    <ReactFlowProvider>
      <RunView detail={q.data} catalog={catalog.data} initialNode={search.gate} />
    </ReactFlowProvider>
  );
}

/** Settings places named in server messages ("… in Settings → AI accounts") as real links. */
const SETTINGS_LINKS: { pattern: RegExp; tab: string }[] = [{ pattern: /Settings\s*→\s*AI accounts|Ustawieni(?:ach|a)\s*→\s*Konta AI/, tab: 'ai-accounts' }];

export function withSettingsLinks(text: string): ReactNode {
  for (const l of SETTINGS_LINKS) {
    const m = l.pattern.exec(text);
    if (!m) continue;
    return (
      <>
        {text.slice(0, m.index)}
        <Link to="/settings" search={{ tab: l.tab } as never} className="font-medium underline underline-offset-2 hover:no-underline">
          {m[0]}
        </Link>
        {withSettingsLinks(text.slice(m.index + m[0].length))}
      </>
    );
  }
  return text;
}

/** Fly the bee when the run is watched passing a gate or finishing, not on load, not per vote. */
function useRunCelebrations(detail: RunDetail) {
  const prev = useRef<{ runId: string; snap: CelebrationSnapshot } | null>(null);
  useEffect(() => {
    const snap = celebrationSnapshot(detail);
    const before = prev.current?.runId === detail.run.id ? prev.current.snap : null;
    const kind = celebrationFor(before, snap);
    if (kind) celebrate({ kind });
    prev.current = { runId: detail.run.id, snap };
  }, [detail]);
}

/**
 * First view of the diagram: fit the whole graph when it stays readable; on big graphs (or a
 * phone) zoom to a readable size around the node that needs attention instead.
 */
function ReadableFit({ focus }: { focus: string | null }) {
  const flow = useReactFlow<HiveFlowNode>();
  const fit = useFitGraph({ minimap: false, controlButtons: 3 });
  const width = useViewportStore((s) => s.width);
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !width) return;
    const id = requestAnimationFrame(() => {
      const nodes = flow.getNodes();
      if (!nodes.length || !nodes.every((n) => n.measured?.width)) return;
      done.current = true;
      void fit().then(() => {
        if (flow.getZoom() >= READABLE_ZOOM) return;
        const target = nodes.find((n) => n.id === focus) ?? nodes.find((n) => n.data.kind === 'start') ?? nodes[0]!;
        const w = target.measured?.width ?? 240;
        const h = target.measured?.height ?? 80;
        void flow.setCenter(target.position.x + w / 2, target.position.y + h / 2, { zoom: READABLE_ZOOM });
      });
    });
    return () => cancelAnimationFrame(id);
  });
  return null;
}

function RunGraphControls() {
  const fit = useFitGraph({ minimap: false, controlButtons: 3 });
  return <GraphControls fit={() => void fit({ duration: 300 })} />;
}

function pickFocus(detail: RunDetail): string | null {
  const latest = latestSteps(detail.run.steps);
  const order: RunStep['status'][] = ['needs_review', 'blocked', 'failed', 'running'];
  for (const st of order) {
    const s = Object.values(latest).find((x) => x.status === st);
    if (s) return s.nodeId;
  }
  return null;
}

function RunView({ detail, catalog, initialNode }: { detail: RunDetail; catalog: Catalog | undefined; initialNode?: string | undefined }) {
  const { run, graph } = detail;
  const latest = useMemo(() => latestSteps(run.steps), [run.steps]);
  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of catalog?.agents ?? []) {
      m.set(a.id, a.name);
      m.set(a.slug, a.name);
    }
    for (const r of catalog?.remoteAgents ?? []) {
      m.set(`a2a:${r.slug}`, r.name);
      m.set(`a2a:${r.id}`, r.name);
    }
    return m;
  }, [catalog]);
  const computed = useMemo(() => graphToFlow(graph, { steps: latest, edgeStates: run.edgeStates, agentNames: names }), [graph, latest, run.edgeStates, names]);
  const [selected, setSelected] = useState<string | null>(() => (initialNode && graph.nodes.some((n) => n.id === initialNode) ? initialNode : pickFocus(detail)));
  useRunCelebrations(detail);
  const [nodes, setNodes, onNodesChange] = useNodesState<HiveFlowNode>(computed.nodes);
  useEffect(() => {
    setNodes((prev) =>
      computed.nodes.map((n) => ({ ...n, selected: n.id === selected, ...(prev.find((p) => p.id === n.id)?.measured ? { measured: prev.find((p) => p.id === n.id)!.measured! } : {}) })),
    );
  }, [computed, selected, setNodes]);
  // follow the run: focus the node that needs attention when nothing is selected
  const lastFocus = useRef<string | null>(null);
  useEffect(() => {
    const f = pickFocus(detail);
    if (f && f !== lastFocus.current && (!selected || latest[selected]?.status === 'succeeded')) setSelected(f);
    lastFocus.current = f;
  }, [detail]); // eslint-disable-line react-hooks/exhaustive-deps

  const cancel = useCancelRun(run.id);
  const retry = useRetryRun(run.id);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const active = run.status === 'running' || run.status === 'blocked' || run.status === 'pending';
  const task = run.context['task'] as { title?: string; number?: number } | undefined;
  const pending = detail.approvals.filter((a) => a.status === 'pending');
  const toReview = Object.values(latest).filter((st) => st.status === 'needs_review');

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* docs/DESIGN.md "Page header": flat on the content plane; the run's state and meta are chips in the row under the title */}
      <RunHeader
        back={
          <Link to="/workflows" search={{ tab: 'runs' } as never} aria-label={tr('backToRuns')} title={tr('backToRuns')}>
            <ArrowLeft />
          </Link>
        }
        title={run.workflowName}
        actions={
          <>
            {detail.workflow && (
              <Link
                to="/workflows/$workflowId"
                params={{ workflowId: detail.workflow.id }}
                className="inline-flex h-control-md items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-muted transition-colors hover:bg-hover hover:text-fg"
              >
                <Pencil className="size-3.5" />
                <span className="hidden sm:inline">{tr('editWorkflow')}</span>
              </Link>
            )}
            {active && (
              <Button size="sm" variant="outline" icon={<Ban className="size-4" />} onClick={() => setConfirmCancel(true)}>
                {tr('cancel')}
              </Button>
            )}
            {(run.status === 'failed' || run.status === 'cancelled') && (
              <Button
                size="sm"
                variant="primary"
                icon={<RotateCcw className="size-4" />}
                loading={retry.isPending}
                onClick={() => void retry.mutateAsync({}).catch((err: Error) => toast.error(tr('couldNotRetry'), { description: err.message }))}
              >
                {tr('retry')}
              </Button>
            )}
          </>
        }
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted">
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <RunStatusBadge status={run.status} deviceHold={run.deviceHold} />
            <Badge>v{run.workflowVersion}</Badge>
            {run.longFlow && <LongFlowChip />}
          </span>
          <span>{tr('start', { dateTime: formatDateTime(run.startedAt) })}</span>
          <span>{tr('duration', { duration: formatDuration(run.startedAt, run.finishedAt) })}</span>
          <ProvenanceInline run={run} catalog={catalog} />
          {task?.title && <span className="truncate">{tr('taskRef', { task: `${task.number ? `#${task.number} ` : ''}${task.title}` })}</span>}
        </div>
        <RevisionLinks run={run} graph={graph} />
        {/* D15: the error is text beside the status chip, not a red band */}
        {run.error && (
          <p className="flex items-start gap-1.5 text-sm text-fg">
            <XCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
            <span className="min-w-0 break-words">{withSettingsLinks(run.error)}</span>
          </p>
        )}
        {pending.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-sm">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <ShieldCheck className="size-4 text-waiting-ink" aria-hidden />
              {tr('waitingForADecision2')}
            </span>
            {pending.map((a) => (
              <button key={a.id} type="button" onClick={() => setSelected(a.nodeId)} className={pillClass(selected === a.nodeId)}>
                {a.title}
              </button>
            ))}
          </div>
        )}
        {toReview.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-sm" role="status">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <SearchCheck className="size-4 text-(--wf-review)" aria-hidden />
              {tr('reviewManually')}
            </span>
            {toReview.map((st) => (
              <button key={st.id} type="button" onClick={() => setSelected(st.nodeId)} className={pillClass(selected === st.nodeId)}>
                {graph.nodes.find((n) => n.id === st.nodeId)?.label || st.nodeId}
              </button>
            ))}
          </div>
        )}
      </RunHeader>

      <div className="relative flex min-h-0 flex-1 flex-col border-t border-border-faint lg:flex-row">
        <div className="relative flex min-h-[340px] flex-1 flex-col">
          <Legend />
          <div className="relative min-h-0 flex-1">
            <ReactFlow<HiveFlowNode>
              nodes={nodes}
              edges={computed.edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              defaultEdgeOptions={defaultEdgeOptions}
              onNodesChange={onNodesChange}
              nodesDraggable={false}
              nodesConnectable={false}
              elementsSelectable
              onNodeClick={(_, n) => setSelected(n.id)}
              onPaneClick={() => setSelected(null)}
              minZoom={GRAPH_MIN_ZOOM}
              deleteKeyCode={null}
              proOptions={{ hideAttribution: true }}
              className="bg-bg"
            >
              <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} />
              <RunGraphControls />
              <ReadableFit focus={selected} />
            </ReactFlow>
          </div>
        </div>
        {/* the step's details and decisions: the run page's own panel next to the graph (below it on narrow screens), D61 */}
        <aside aria-label={tr('stepDetails')} className="flex max-h-[55%] min-h-0 flex-col border-t border-border-faint lg:max-h-none lg:w-[26rem] lg:border-t-0 lg:border-l">
          <SidePanel detail={detail} nodeId={selected} catalog={catalog} />
        </aside>
      </div>
      <ConfirmDialog
        open={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        title={tr('cancelTheRun')}
        description={tr('runningAgentsWillBeStopped')}
        confirmLabel={tr('cancelRun')}
        danger
        loading={cancel.isPending}
        onConfirm={() =>
          void cancel.mutateAsync({}).then(
            () => setConfirmCancel(false),
            (err: Error) => toast.error(tr('couldNotCancel'), { description: err.message }),
          )
        }
      />
    </div>
  );
}

/**
 * The run page's header (docs/DESIGN.md "Page header"): `PageHeader` with the back link, the title
 * and the actions, then the run's chips and meta in rows under it, flat on the content plane (no
 * band, no border). Full width, so it lines up with the graph below.
 */
export function RunHeader({ back, title, actions, children }: { back: ReactNode; title: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <>
      <PageHeader width="full" back={back} title={title} actions={actions} className="[&>div]:pb-2 sm:[&>div]:pb-2" />
      {children && <div className="w-full shrink-0 space-y-1.5 px-4 pb-3 sm:px-6">{children}</div>}
    </>
  );
}

/** PLQ-561 part 6 (D57): "Revision of run …" / "Revised in run …" (the original stays as the record). */
export function RevisionLinks({ run, graph }: { run: RunDetail['run']; graph: RunDetail['graph'] }) {
  const of = run.revisionOf ?? null;
  const revisions = run.revisions ?? [];
  if (!of && !revisions.length) return null;
  const label = (nodeId: string) => graph.nodes.find((n) => n.id === nodeId)?.label || nodeId;
  const link = 'font-medium text-fg underline underline-offset-2 hover:no-underline';
  return (
    <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted" data-testid="revision-links">
      {of && (
        <span>
          <Link to="/workflows/runs/$runId" params={{ runId: of.runId }} className={link}>
            {tr('revision.of', { run: `#${of.runId.slice(0, 8)}` })}
          </Link>{' '}
          {tr('revision.from', { step: label(of.nodeId) })}
        </span>
      )}
      {revisions.map((r) => (
        <span key={r.id}>
          <Link to="/workflows/runs/$runId" params={{ runId: r.id }} className={link}>
            {tr('revision.in', { run: `#${r.id.slice(0, 8)}` })}
          </Link>{' '}
          {tr('revision.from', { step: label(r.nodeId) })}
        </span>
      ))}
    </div>
  );
}

/** Why the run started (PLAN §15.1 p.3b) and whether it acts with the owner's authority. */
export function ProvenanceInline({ run, catalog }: { run: RunDetail['run']; catalog: Catalog | undefined }) {
  const p = run.provenance;
  const actor = p?.actorId ? (catalog?.members.find((m) => m.id === p.actorId)?.name ?? catalog?.agents.find((a) => a.id === p.actorId)?.name) : undefined;
  const v = provenanceView(p, { actor });
  return (
    <span className="inline-flex items-center gap-1" title={v.trusted ? AUTHORITY_TEXT.trusted : AUTHORITY_TEXT.untrusted}>
      {tr('cause', { cause: v.label })}
      {v.detail ? ` (${v.detail})` : ''}
      {!v.trusted && (
        <Badge tone="warning" className="ml-1">
          {tr('withoutOwnerPermissions')}
        </Badge>
      )}
    </span>
  );
}

export const LEGEND_STATUSES: RunStep['status'][] = ['pending', 'running', 'blocked', 'needs_review', 'succeeded', 'failed', 'skipped'];

/**
 * Status legend as a strip above the canvas (never an overlay: it used to cover nodes); on
 * phones it scrolls sideways instead of wrapping into several lines.
 */
export function Legend() {
  return (
    <div
      aria-label={tr('statusLegend')}
      className="flex shrink-0 gap-x-3 overflow-x-auto border-b border-border-faint px-4 py-1.5 text-[11px] whitespace-nowrap text-muted scrollbar-thin sm:flex-wrap sm:gap-y-1 sm:overflow-visible"
    >
      {LEGEND_STATUSES.map((s) => {
        const m = STEP_STATUS_META[s];
        const StatusIcon = m.icon;
        return (
          <span key={s} className="inline-flex items-center gap-1">
            <StatusIcon className={cn('size-3.5', m.text)} aria-hidden />
            {m.label}
          </span>
        );
      })}
    </div>
  );
}

type PanelTab = 'step' | 'artifacts' | 'context' | 'decisions';

function SidePanel({ detail, nodeId, catalog }: { detail: RunDetail; nodeId: string | null; catalog: Catalog | undefined }) {
  const [tab, setTab] = useState<PanelTab>('step');
  useEffect(() => {
    if (nodeId) setTab('step');
  }, [nodeId]);
  const run = detail.run;
  // PLQ-561 part 6 (D57): the agent decisions of a "Decide and report" run (the agents module fills the slot)
  const decisions = Boolean(run.longFlow || run.revisionOf) && slotEntries('workflow.run.decisions').length > 0;
  return (
    <>
      <Tabs<PanelTab>
        className="px-2"
        value={tab}
        onChange={setTab}
        items={[
          { id: 'step', label: tr('step') },
          { id: 'artifacts', label: tr('artifactsCount', { count: detail.artifacts.length }) },
          { id: 'context', label: tr('context') },
          ...(decisions ? [{ id: 'decisions' as const, label: tr('agentDecisions') }] : []),
        ]}
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-4 scrollbar-thin">
        {tab === 'step' && (nodeId ? <StepDetails key={nodeId} detail={detail} nodeId={nodeId} catalog={catalog} /> : <p className="text-sm text-muted">{tr('clickANodeOnThe')}</p>)}
        {tab === 'artifacts' && <ArtifactsTab detail={detail} />}
        {tab === 'context' && <JsonBlock value={detail.run.context} />}
        {tab === 'decisions' && decisions && <ModuleSlot name="workflow.run.decisions" props={{ workflowRunId: run.id, flowId: run.flowId ?? run.id }} />}
      </div>
    </>
  );
}

/** a small muted heading in the step panel (sentence case, like a list group's label) */
const SECTION_LABEL = 'text-xs font-medium text-muted';

/** output, input and context: a plain mono block on the faint fill */
function JsonBlock({ value }: { value: unknown }) {
  return <pre className="overflow-x-auto rounded-lg bg-fill p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-words">{JSON.stringify(value, null, 2)}</pre>;
}

function StepDetails({ detail, nodeId, catalog }: { detail: RunDetail; nodeId: string; catalog: Catalog | undefined }) {
  const node = detail.graph.nodes.find((n) => n.id === nodeId);
  const attempts = detail.run.steps.filter((s) => s.nodeId === nodeId).sort((a, b) => b.attempt - a.attempt);
  const [attemptNo, setAttemptNo] = useState<number | null>(null);
  const step = attempts.find((s) => s.attempt === attemptNo) ?? attempts[0];
  const logRef = useRef<HTMLPreElement>(null);
  const providerNames = useProviderNames();
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [step?.log]);
  if (!node) return <p className="text-sm text-muted">{tr('theNodeDoesNotExist')}</p>;
  const meta = NODE_KIND_META[node.kind];
  const Icon = meta.icon;
  // PLQ-577: a step waiting for a device is not waiting for a person (no amber hand)
  const status = step ? stepStatusMeta(step.status, deviceHoldOf(step).deviceHold) : STEP_STATUS_META.pending;
  const approval = step ? detail.approvals.filter((a) => a.stepId === step.id).at(-1) : undefined;
  const output = step?.output ?? null;
  const result = output && typeof output['result'] === 'string' ? output['result'] : null;
  const isCurrent = step?.id === attempts[0]?.id;
  const errorShownAbove = !!step?.error && !!detail.run.error?.includes(step.error);
  // PLQ-542 (D52): a review step's findings with their models; the model behind any agent step (D28)
  const review = node?.kind === 'agent' && step?.status === 'succeeded' ? reviewViewOfStepOutput(output) : null;
  const stepModel =
    node?.kind === 'agent' && output && typeof output['provider'] === 'string' ? { provider: output['provider'], model: typeof output['model'] === 'string' ? output['model'] : null } : null;
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <span className={cn('grid size-9 shrink-0 place-items-center rounded-lg [&>svg]:size-4', meta.chip)}>
          <Icon />
        </span>
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{node.label || meta.label}</div>
          <div className="text-xs text-muted">{meta.label}</div>
        </div>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>
      {step?.meta?.['copiedFrom'] ? <p className="text-xs text-muted">{tr('revision.copied')}</p> : null}
      {attempts.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted">{tr('attempts')}</span>
          {attempts.map((a) => (
            <button key={a.id} type="button" onClick={() => setAttemptNo(a.attempt)} className={pillClass(a.id === step?.id)}>
              #{a.attempt} <span className={cn('inline-block size-1.5 rounded-full', STEP_STATUS_META[a.status].dot)} />
            </button>
          ))}
        </div>
      )}
      {step && (
        <dl className="grid grid-cols-2 gap-2 text-xs">
          <div>
            <dt className="text-subtle">{tr('start2')}</dt>
            <dd>{formatDateTime(step.startedAt)}</dd>
          </div>
          <div>
            <dt className="text-subtle">{tr('time')}</dt>
            <dd>{step.startedAt ? formatDuration(step.startedAt, step.finishedAt) : '–'}</dd>
          </div>
          {stepModel && !review && (
            <div className="col-span-2">
              <dt className="text-subtle">{tr('stepRunModel')}</dt>
              <dd className="mt-0.5">
                <ModelChip provider={stepModel.provider} model={stepModel.model} names={providerNames} />
              </dd>
            </div>
          )}
        </dl>
      )}
      {step?.error &&
        (errorShownAbove ? (
          <p className="flex items-center gap-1.5 text-sm text-fg">
            <XCircle className="size-4 shrink-0 text-danger" aria-hidden />
            {tr('thisStepStoppedTheRun')}
          </p>
        ) : (
          // D15: the error is text with the status chip above, not a red box
          <p className="flex items-start gap-1.5 text-sm text-fg">
            <XCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
            <span className="min-w-0 break-words">{withSettingsLinks(step.error)}</span>
          </p>
        ))}

      {step && isCurrent && step.status === 'needs_review' && detail.run.status !== 'cancelled' && <ReviewBox runId={detail.run.id} nodeId={nodeId} step={step} run={detail.run} />}
      {node.kind === 'approval' && approval && <GateDecisionCard detail={detail} approval={approval} catalog={catalog} current={isCurrent} />}
      {(node.kind === 'agent' || node.kind === 'action') && step && isCurrent && step.status === 'failed' && detail.run.status !== 'cancelled' && detail.run.status !== 'succeeded' && (
        <ManualResultBox runId={detail.run.id} nodeId={nodeId} hasArtifact={Boolean(node.config['artifact'])} />
      )}
      {/* PLQ-414: the step waits; its payer (the workflow's acting user) has no account / limit; no fallback */}
      {node.kind === 'agent' && step && isCurrent && step.status === 'blocked' && typeof step.output?.['payerBlocked'] === 'string' && (
        <div role="status" className="card-quiet flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
          <span className="min-w-0 flex-1">
            {step.output['payerBlocked'] === 'limit' ? tr('payerBlocked.limit') : step.output['payerBlocked'] === 'no_runner' ? tr('payerBlocked.runner') : tr('payerBlocked.account')}
          </span>
          <HandoffButton variant="outline" target={{ kind: 'workflow_step', id: detail.run.id, nodeId, title: `${detail.run.workflowName ?? 'Workflow'}: ${node.label || nodeId}` }} />
          {Array.isArray(step.output['blockedReviewers']) && <BlockedReviewers runId={detail.run.id} nodeId={nodeId} reviewers={step.output['blockedReviewers'] as unknown as BlockedReviewer[]} />}
        </div>
      )}
      {/* PLQ-574 (D60, a1): an automatic start waits for, or has no, device of the author; "Hand off…" right away */}
      {node.kind === 'agent' && step && isCurrent && step.status === 'blocked' && parseRunnerHold(step.output?.['runnerHold']) && (
        <RunnerHoldBox
          runId={detail.run.id}
          nodeId={nodeId}
          hold={parseRunnerHold(step.output?.['runnerHold'])!}
          handoff={<HandoffButton variant="outline" target={{ kind: 'workflow_step', id: detail.run.id, nodeId, title: `${detail.run.workflowName ?? 'Workflow'}: ${node.label || nodeId}` }} />}
        />
      )}
      {/* PLAN §5a: an agent step that failed (e.g. exhausted Claude limits) can run on a teammate's account */}
      {node.kind === 'agent' && step && isCurrent && step.status === 'failed' && !node.config['remoteAgent'] && !node.config['remoteAgentId'] && (
        <div className="card-quiet flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
          <span className="text-muted">{tr('theAgentDidNotStart')}</span>
          <HandoffButton variant="outline" target={{ kind: 'workflow_step', id: detail.run.id, nodeId, title: `${detail.run.workflowName ?? 'Workflow'}: ${node.label || nodeId}` }} />
        </div>
      )}
      {node.kind === 'decision' && step && <DecisionBox runId={detail.run.id} nodeId={nodeId} step={step} run={detail.run} current={isCurrent} />}
      {node.kind === 'human_task' && step && <HumanTaskBox runId={detail.run.id} nodeId={nodeId} step={step} canComplete={isCurrent && (step.status === 'blocked' || step.status === 'running')} />}

      {review && <ReviewFindingsPanel review={review} names={providerNames} />}
      {result !== null &&
        (review ? (
          // the findings above come from this text; keep the full answer one click away
          <details>
            <summary className={SECTION_LABEL}>{tr('fullReviewText')}</summary>
            <div className="card-quiet mt-1.5 p-3 text-sm">
              <Markdown>{result || tr('emptyMarkdown')}</Markdown>
            </div>
          </details>
        ) : (
          <section className="space-y-1.5">
            <h4 className={SECTION_LABEL}>{tr('result2')}</h4>
            <div className="card-quiet p-3 text-sm">
              <Markdown>{result || tr('emptyMarkdown')}</Markdown>
            </div>
          </section>
        ))}
      {output && node.kind !== 'approval' && (result === null || Object.keys(output).length > 1) && (
        // a decision point's output is shown in its box above; the raw JSON stays one click away
        <details className="group" open={result === null && node.kind !== 'decision'}>
          <summary className={SECTION_LABEL}>{tr('output')}</summary>
          <div className="mt-1.5">
            <JsonBlock value={result !== null ? Object.fromEntries(Object.entries(output).filter(([k]) => k !== 'result')) : output} />
          </div>
        </details>
      )}
      {step && Object.keys(step.input).length > 0 && (
        <details>
          <summary className={SECTION_LABEL}>{tr('inputAfterVariableSubstitution')}</summary>
          <div className="mt-1.5">
            <JsonBlock value={step.input} />
          </div>
        </details>
      )}
      {step?.log ? (
        // a failed step's log mostly repeats the cause shown above; keep it one click away
        <details className="group" open={!step.error}>
          <summary className={SECTION_LABEL}>
            {tr('log')}
            {step.error ? ` (${step.log.trim().split('\n').length})` : ''}
          </summary>
          <pre ref={logRef} className="mt-1.5 max-h-72 overflow-y-auto rounded-lg bg-fill p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-words text-fg scrollbar-thin">
            {localizeLog(step.log, step.startedAt ?? detail.run.startedAt)}
          </pre>
        </details>
      ) : (
        <section className="space-y-1.5">
          <h4 className={SECTION_LABEL}>{tr('log')}</h4>
          <p className="text-sm text-muted">{step?.status === 'pending' ? tr('theStepHasNotStarted') : tr('noEntries')}</p>
        </section>
      )}
    </div>
  );
}

/**
 * "Review manually": the step's effect is uncertain (e.g. the server restarted during an
 * integration call that the app cannot verify). A person checks the external system and decides.
 */
export function ReviewBox({ runId, nodeId, step, run }: { runId: Id; nodeId: string; step: RunStep; run: RunDetail['run'] }) {
  const { user, hasRole } = useSession();
  const review = useReviewStep(runId);
  const [comment, setComment] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const mayDecide = hasRole('admin') || (run.startedBy.kind === 'user' && run.startedBy.id === user.id);
  const submit = async (decision: 'accept' | 'retry' | 'reject') => {
    try {
      await review.mutateAsync({ nodeId, decision, ...(comment.trim() ? { comment: comment.trim() } : {}) });
      toast.success(decision === 'accept' ? tr('markedAsDone') : decision === 'retry' ? tr('retryingTheStep') : tr('stepRejected'));
      setComment('');
      setRejecting(false);
    } catch (err) {
      toast.error(tr('couldNotSaveTheDecision'), { description: (err as Error).message });
    }
  };
  return (
    // the quiet card (D70): the state is the chip, never a coloured border
    <section className="card-quiet space-y-3 p-3" data-testid="review-box">
      <div className="flex items-center gap-2">
        <span className="card-quiet-icon" aria-hidden>
          <SearchCheck />
        </span>
        <span className="min-w-0 flex-1 font-medium">{tr('reviewManually2')}</span>
        <Badge tone={STEP_STATUS_META.needs_review.tone}>{STEP_STATUS_META.needs_review.label}</Badge>
      </div>
      {step.review?.reason && <p className="text-sm whitespace-pre-wrap">{step.review.reason}</p>}
      {step.idempotencyKey && <p className="text-xs text-muted">{rich('idempotencyKey', { key: <code className="font-mono break-all">{step.idempotencyKey}</code> })}</p>}
      {mayDecide ? (
        <div className="space-y-2 border-t border-border-faint pt-3">
          <Textarea aria-label={tr('comment')} rows={2} placeholder={rejecting ? tr('whyReject') : tr('whatWasCheckedOptional')} value={comment} onChange={(e) => setComment(e.target.value)} />
          <div className="flex flex-wrap justify-end gap-2">
            {rejecting ? (
              <>
                <Button size="sm" variant="ghost" onClick={() => setRejecting(false)}>
                  {tr('back')}
                </Button>
                <Button size="sm" variant="danger" disabled={!comment.trim()} loading={review.isPending} onClick={() => void submit('reject')}>
                  {tr('rejectStep')}
                </Button>
              </>
            ) : (
              <>
                <Button size="sm" variant="ghost" onClick={() => setRejecting(true)}>
                  {tr('reject2')}
                </Button>
                <Button size="sm" variant="outline" icon={<RotateCcw className="size-4" />} loading={review.isPending} onClick={() => void submit('retry')}>
                  {tr('retry')}
                </Button>
                <Button size="sm" variant="primary" icon={<CheckCircle2 className="size-4" />} loading={review.isPending} onClick={() => void submit('accept')}>
                  {tr('markAsDone')}
                </Button>
              </>
            )}
          </div>
          <p className="text-xs text-muted">{tr('retryRunsTheStepAgain')}</p>
        </div>
      ) : (
        <p className="text-xs text-muted">{tr('thePersonWhoStartedThe2')}</p>
      )}
    </section>
  );
}

/** Human override of a failed agent/action step: paste the result and let the run continue. */
function ManualResultBox({ runId, nodeId, hasArtifact }: { runId: Id; nodeId: string; hasArtifact: boolean }) {
  const complete = useCompleteHumanTask(runId);
  const [open, setOpen] = useState(false);
  const [output, setOutput] = useState('');
  const [comment, setComment] = useState('');
  if (!open) {
    return (
      <div className="card-quiet flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
        <span className="text-muted">{tr('youCanFillInThe')}</span>
        <Button size="sm" variant="outline" icon={<Pencil className="size-4" />} onClick={() => setOpen(true)}>
          {tr('fillInManually')}
        </Button>
      </div>
    );
  }
  const submit = async () => {
    try {
      await complete.mutateAsync({ nodeId, output, ...(comment.trim() ? { comment: comment.trim() } : {}) });
      toast.success(tr('stepFilledIn'), { description: tr('theRunContinues') });
      setOpen(false);
      setOutput('');
    } catch (err) {
      toast.error(tr('couldNotFillInThe'), { description: (err as Error).message });
    }
  };
  return (
    <div className="card-quiet space-y-2 p-3">
      <div className="text-sm font-medium">{tr('stepResultMarkdown')}</div>
      <Textarea aria-label={tr('stepResult')} rows={8} value={output} onChange={(e) => setOutput(e.target.value)} placeholder={tr('eGThePrdOr')} />
      {hasArtifact && <p className="text-xs text-muted">{tr('theTextIsSavedAs')}</p>}
      <Input aria-label={tr('comment')} placeholder={tr('commentOptional')} value={comment} onChange={(e) => setComment(e.target.value)} />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          {tr('cancel')}
        </Button>
        <Button size="sm" variant="primary" icon={<CheckCircle2 className="size-4" />} disabled={!output.trim()} loading={complete.isPending} onClick={() => void submit()}>
          {tr('saveAndContinue')}
        </Button>
      </div>
    </div>
  );
}

function HumanTaskBox({ runId, nodeId, step, canComplete }: { runId: Id; nodeId: string; step: RunStep; canComplete: boolean }) {
  const complete = useCompleteHumanTask(runId);
  const [comment, setComment] = useState('');
  const output = step.output ?? {};
  const taskNumber = typeof output['taskNumber'] === 'number' ? output['taskNumber'] : null;
  const taskId = typeof output['taskId'] === 'string' ? output['taskId'] : null;
  return (
    <section className="card-quiet space-y-3 p-3">
      <div className="flex items-center gap-2">
        <span className="card-quiet-icon" aria-hidden>
          <ClipboardCheck />
        </span>
        <span className="min-w-0 flex-1 font-medium">{typeof output['title'] === 'string' ? output['title'] : tr('taskForAPerson')}</span>
      </div>
      {taskNumber !== null && taskId ? (
        <Link to="/tasks/$taskId" params={{ taskId }} className="inline-flex items-center gap-1 text-sm text-info hover:underline">
          {tr('taskOnBoard', { number: taskNumber })} <ExternalLink className="size-3.5" />
        </Link>
      ) : (
        <p className="text-sm text-muted">{tr('theStepDidNotCreate')}</p>
      )}
      {canComplete && (
        <div className="space-y-2 border-t border-border-faint pt-3">
          <Input aria-label={tr('comment')} placeholder={tr('commentOptional')} value={comment} onChange={(e) => setComment(e.target.value)} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              loading={complete.isPending}
              onClick={() =>
                void complete
                  .mutateAsync({ nodeId, failed: true, ...(comment.trim() ? { comment: comment.trim() } : {}) })
                  .catch((err: Error) => toast.error(tr('error'), { description: err.message }))
              }
            >
              {tr('cannotBeDone')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<CheckCircle2 className="size-4" />}
              loading={complete.isPending}
              onClick={() =>
                void complete.mutateAsync({ nodeId, ...(comment.trim() ? { comment: comment.trim() } : {}) }).catch((err: Error) => toast.error(tr('error'), { description: err.message }))
              }
            >
              {tr('markAsDone')}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

function ArtifactsTab({ detail }: { detail: RunDetail }) {
  const [adding, setAdding] = useState(false);
  const [preview, setPreview] = useState<Artifact | null>(null);
  return (
    <div className="space-y-3">
      {detail.artifacts.length === 0 && <p className="text-sm text-muted">{tr('theStepsHaveNotSaved')}</p>}
      {detail.artifacts.length > 0 && (
        // D69: row-shaped data is one grouped list
        <ListGroup>
          {detail.artifacts.map((a) => (
            <ListRow
              key={a.id}
              leading={<FileText className="text-muted" />}
              title={a.title}
              description={
                <span className="font-mono text-[11px] text-subtle">
                  {a.name}
                  {a.nodeId ? ` · ${detail.graph.nodes.find((n) => n.id === a.nodeId)?.label ?? a.nodeId}` : ''}
                </span>
              }
              actionsVisible
              actions={
                a.docId ? (
                  <Link to="/knowledge/doc/$docId" params={{ docId: a.docId }} className="text-sm text-link hover:underline">
                    {tr('open')}
                  </Link>
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => setPreview(a)}>
                    {tr('preview')}
                  </Button>
                )
              }
            />
          ))}
        </ListGroup>
      )}
      <Button size="sm" variant="outline" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
        {tr('addArtifact')}
      </Button>
      <AddArtifactDialog runId={detail.run.id} open={adding} onClose={() => setAdding(false)} />
      <Dialog open={!!preview} onClose={() => setPreview(null)} title={preview?.title ?? ''} size="lg">
        {preview?.body && <Markdown>{preview.body}</Markdown>}
      </Dialog>
    </div>
  );
}

function AddArtifactDialog({ runId, open, onClose }: { runId: Id; open: boolean; onClose: () => void }) {
  const add = useAddArtifact(runId);
  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const submit = async () => {
    try {
      await add.mutateAsync({ name: name.trim(), ...(title.trim() ? { title: title.trim() } : {}), body });
      toast.success(tr('artifactAdded'));
      setName('');
      setTitle('');
      setBody('');
      onClose();
    } catch (err) {
      toast.error(tr('couldNotAddTheArtifact'), { description: (err as Error).message });
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tr('addArtifact')}
      description={tr('theDocumentIsSavedIn')}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {tr('cancel')}
          </Button>
          <Button variant="primary" disabled={!name.trim() || !body.trim()} loading={add.isPending} onClick={() => void submit()}>
            {tr('add')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={tr('name')} help={tr('eGSpecAsIn')}>
            {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} data-autofocus />}
          </Field>
          <Field label={tr('title')}>{(p) => <Input {...p} value={title} onChange={(e) => setTitle(e.target.value)} />}</Field>
        </div>
        <Field label={tr('contentMarkdown')}>{(p) => <Textarea {...p} rows={10} value={body} onChange={(e) => setBody(e.target.value)} className="font-mono text-[13px]" />}</Field>
      </div>
    </Dialog>
  );
}

interface BlockedReviewer {
  index: number;
  provider: string;
  model: string | null;
  error?: string | null;
}

/**
 * PLQ-541 (D52): the reviewers of a multi-model review that wait for the payer. A person can skip
 * one (the step goes on with the others); "Hand off…" above runs the remaining ones on another
 * person's account. Never automatic: no silent fallback (D9).
 */
function BlockedReviewers({ runId, nodeId, reviewers }: { runId: Id; nodeId: string; reviewers: BlockedReviewer[] }) {
  const skip = useSkipReviewer(runId);
  return (
    <ul className="basis-full space-y-1.5">
      {reviewers.map((r) => (
        <li key={r.index} className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 flex-1 text-muted">
            {tr('blockedReviewer', { n: r.index + 1, model: [r.provider, r.model].filter(Boolean).join(' ') })}
            {r.error ? `: ${r.error}` : ''}
          </span>
          <Button
            size="sm"
            variant="outline"
            loading={skip.isPending}
            onClick={() => skip.mutate({ nodeId, index: r.index }, { onError: (err) => toast.error(tr('skipReviewerFailed'), { description: (err as Error).message }) })}
          >
            {tr('skipReviewer')}
          </Button>
        </li>
      ))}
    </ul>
  );
}

/**
 * PLQ-574 (D60, a1): the step has no runner: waiting for the author's device (until the deadline) or
 * blocked. PLQ-577: the shared notice (chat, run page, automations), with the countdown.
 */
function RunnerHoldBox({ runId, nodeId, hold, handoff }: { runId: Id; nodeId: string; hold: RunnerHold; handoff: ReactNode }) {
  const retry = useRetryRunnerHold(runId);
  const text = hold.state === 'waiting' ? tr('runnerHold.waitingShort') : tr(`runnerHold.${hold.reason}`);
  return (
    <DeviceWaitNotice
      state={hold.state}
      deadline={hold.state === 'waiting' ? hold.deadline : null}
      noDevice={hold.state === 'blocked' && hold.reason === 'no_device'}
      data-testid="runner-hold"
      actions={
        <>
          {hold.state === 'blocked' && (
            <Button
              variant="ghost"
              size="sm"
              icon={<RotateCcw className="size-4" />}
              loading={retry.isPending}
              onClick={() =>
                retry.mutate(nodeId, {
                  onSuccess: () => toast.success(tr('runnerHold.retried')),
                  onError: (err) => toast.error((err as Error).message),
                })
              }
            >
              {tr('runnerHold.retry')}
            </Button>
          )}
          {handoff}
        </>
      }
    >
      {text}
      {hold.state === 'waiting' && hold.coalesced ? <span className="block text-xs text-muted">{tr('runnerHold.coalesced', { count: hold.coalesced })}</span> : null}
    </DeviceWaitNotice>
  );
}
