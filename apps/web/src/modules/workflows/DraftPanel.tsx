import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Info, ShieldAlert, Sparkles, X } from 'lucide-react';
import { WORKFLOW_DRAFT_INSTRUCTION_MAX, type WorkflowDraftGateChange, type WorkflowDraftResponse, type WorkflowDraftTrigger, type WorkflowGraph } from '@hive/contracts';
import { Badge, Button, Field, Textarea } from '@/ui';
import { requestWorkflowDraft } from './api';
import { DraftErrorNote, DraftWorking, useElapsedSeconds } from './DescribeWorkflowDialog';
import { draftErrorView, isAbort, type DraftErrorView, type DraftSession } from './draft';
import { workflowsMessages } from './messages';
import type { GraphIssue } from './types';

const { t: tr } = workflowsMessages;

/** What the panel shows about the draft (the last answer plus the gate changes so far). */
export interface DraftView {
  summary: string;
  assumptions: string[];
  unknowns: string[];
  trigger: WorkflowDraftTrigger | null;
  gateChanges: WorkflowDraftGateChange[];
}

export function triggerKindLabel(kind: WorkflowDraftTrigger['kind']): string {
  return tr(`draft.trigger.${kind}`);
}

/** "Gate removed" / "Gate changed: approvers, mode" (shown in the panel and before saving). */
export function GateChangeList({ changes }: { changes: WorkflowDraftGateChange[] }) {
  return (
    <ul className="space-y-2" data-testid="gate-changes">
      {changes.map((c) => (
        <li key={c.nodeId} className="flex flex-wrap items-center gap-1.5 text-sm">
          <Badge tone={c.change === 'removed' ? 'danger' : 'warning'}>{c.change === 'removed' ? tr('draft.gateRemoved') : tr('draft.gateChanged')}</Badge>
          <span className="font-medium text-fg">{c.label || c.nodeId}</span>
          {c.change === 'changed' && c.fields.length > 0 && <span className="text-xs text-muted">{tr('draft.gateFields', { fields: c.fields.join(', ') })}</span>}
        </li>
      ))}
    </ul>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2 border-t border-border pt-4 first:border-t-0 first:pt-0">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-subtle">{title}</h4>
      {children}
    </section>
  );
}

export interface DraftPanelProps {
  session: Pick<DraftSession, 'description' | 'projectId'>;
  view: DraftView;
  /** live validation of the graph in the editor */
  issues: GraphIssue[];
  nodeLabel: (nodeId: string) => string | undefined;
  onSelectNode: (nodeId: string) => void;
  /** the graph as the editor shows it now (sent as `previous` with a refinement) */
  currentGraph: () => WorkflowGraph;
  onRefined: (response: WorkflowDraftResponse) => void;
  onClose?: () => void;
}

/**
 * PLQ-528: beside the draft graph: what the drafting model understood, its assumptions, what is
 * unclear, the suggested trigger (text only: no automation is created), validation issues linked to
 * their nodes, changed or removed gates, and "Change something" (a refinement).
 */
export function DraftPanel({ session, view, issues, nodeLabel, onSelectNode, currentGraph, onRefined, onClose }: DraftPanelProps) {
  const [instruction, setInstruction] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<DraftErrorView | null>(null);
  const abort = useRef<AbortController | null>(null);
  const seconds = useElapsedSeconds(pending);
  const text = instruction.trim();

  useEffect(() => () => abort.current?.abort(), []);

  const cancel = () => {
    abort.current?.abort();
    abort.current = null;
    setPending(false);
  };

  const refine = async () => {
    if (!text || pending) return;
    const controller = new AbortController();
    abort.current = controller;
    setPending(true);
    setError(null);
    try {
      const response = await requestWorkflowDraft({ description: session.description, projectId: session.projectId, previous: { graph: currentGraph() }, instruction: text }, controller.signal);
      if (controller.signal.aborted) return;
      setPending(false);
      abort.current = null;
      setInstruction('');
      onRefined(response);
    } catch (err) {
      if (isAbort(err) || controller.signal.aborted) return;
      setPending(false);
      abort.current = null;
      setError(draftErrorView(err));
    }
  };

  return (
    <div className="flex h-full flex-col" data-testid="draft-panel">
      <header className="flex items-center gap-2.5 border-b border-border px-4 py-3">
        <span className="grid size-8 place-items-center rounded-lg bg-surface-2 text-muted">
          <Sparkles className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">{tr('draft.panelTitle')}</div>
          <div className="truncate text-xs text-muted">{tr('draft.notSaved')}</div>
        </div>
        {onClose && (
          <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={tr('closePanel')}>
            <X className="size-4" />
          </Button>
        )}
      </header>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 scrollbar-thin">
        {view.gateChanges.length > 0 && (
          <section className="space-y-2 rounded-lg border border-border bg-surface p-3" aria-labelledby="draft-gate-changes">
            <h4 id="draft-gate-changes" className="flex items-center gap-1.5 text-sm font-semibold text-fg">
              <ShieldAlert className="size-4 text-danger" aria-hidden />
              {tr('draft.gateChangesTitle')}
            </h4>
            <p className="text-xs text-muted">{tr('draft.gateChangesHelp')}</p>
            <GateChangeList changes={view.gateChanges} />
          </section>
        )}
        <Section title={tr('draft.understood')}>
          <p className="whitespace-pre-wrap text-sm text-fg">{view.summary || tr('draft.noSummary')}</p>
        </Section>
        {view.unknowns.length > 0 && (
          <Section title={tr('draft.unknowns')}>
            <ul className="space-y-1.5">
              {view.unknowns.map((u, k) => (
                <li key={k} className="flex items-start gap-1.5 text-sm">
                  <Badge tone="warning" className="shrink-0">
                    {tr('draft.unclear')}
                  </Badge>
                  <span className="min-w-0 text-fg">{u}</span>
                </li>
              ))}
            </ul>
          </Section>
        )}
        {view.assumptions.length > 0 && (
          <Section title={tr('draft.assumptions')}>
            <ul className="list-disc space-y-1 pl-5 text-sm text-fg">
              {view.assumptions.map((a, k) => (
                <li key={k}>{a}</li>
              ))}
            </ul>
          </Section>
        )}
        <Section title={tr('draft.triggerTitle')}>
          {view.trigger ? (
            <p className="text-sm text-fg">
              <Badge className="mr-1.5">{triggerKindLabel(view.trigger.kind)}</Badge>
              {view.trigger.detail}
            </p>
          ) : (
            <p className="text-sm text-muted">{tr('draft.noTrigger')}</p>
          )}
          <p className="flex items-start gap-1.5 text-xs text-muted">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            {tr('draft.triggerNote')}
          </p>
        </Section>
        <Section title={tr('draft.issuesTitle')}>
          {issues.length === 0 ? (
            <p className="text-sm text-muted">{tr('noProblemsFound')}</p>
          ) : (
            <ul className="space-y-1.5">
              {issues.map((i, k) => {
                const label = i.nodeId ? nodeLabel(i.nodeId) : undefined;
                const body = (
                  <>
                    <Badge tone={i.level === 'error' ? 'danger' : 'warning'} className="shrink-0">
                      {i.level === 'error' ? tr('draft.issueError') : tr('draft.issueWarning')}
                    </Badge>
                    <span className="min-w-0">
                      {label && <span className="font-medium">{label}: </span>}
                      {i.message}
                    </span>
                  </>
                );
                return (
                  <li key={k}>
                    {i.nodeId ? (
                      <button
                        type="button"
                        onClick={() => onSelectNode(i.nodeId!)}
                        className="flex min-h-control-md w-full items-start gap-1.5 rounded-md px-2 py-1.5 text-left text-sm text-fg hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-ring"
                        title={tr('draft.showStep')}
                      >
                        {body}
                      </button>
                    ) : (
                      <div className="flex items-start gap-1.5 px-2 py-1.5 text-sm text-fg">{body}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
        <Section title={tr('draft.refineTitle')}>
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void refine();
            }}
          >
            <Field label={tr('draft.refineLabel')} help={tr('draft.refineHelp')}>
              {(p) => (
                <Textarea
                  {...p}
                  rows={3}
                  maxLength={WORKFLOW_DRAFT_INSTRUCTION_MAX}
                  value={instruction}
                  disabled={pending}
                  onChange={(e) => setInstruction(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                      e.preventDefault();
                      void refine();
                    }
                  }}
                  placeholder={tr('draft.refinePlaceholder')}
                />
              )}
            </Field>
            {pending && <DraftWorking seconds={seconds} label={tr('draft.refining')} />}
            {error && <DraftErrorNote error={error} />}
            <div className="flex justify-end gap-2">
              {pending && (
                <Button variant="ghost" size="sm" onClick={cancel}>
                  {tr('cancel')}
                </Button>
              )}
              <Button type="submit" variant="outline" size="sm" icon={<Sparkles className="size-4" />} loading={pending} disabled={!text || pending}>
                {tr('draft.refine')}
              </Button>
            </div>
          </form>
        </Section>
      </div>
    </div>
  );
}
