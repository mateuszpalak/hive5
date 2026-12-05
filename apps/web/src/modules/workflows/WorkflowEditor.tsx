import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useBlocker, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { Background, BackgroundVariant, ReactFlow, ReactFlowProvider, useEdgesState, useNodesState, useReactFlow, type Connection } from '@xyflow/react';
import { ArrowLeft, Gauge, History, Laptop, ListChecks, MoreHorizontal, Play, Save, Sparkles, Store } from 'lucide-react';
import type { Id, JsonObject, WorkflowDraftResponse, WorkflowGraph, WorkflowNodeKind } from '@hive/contracts';
import { api, useLeaveGuard, useServerCapability, useSession } from '@/shell';
import { Badge, Button, cn, ConfirmDialog, Dialog, EmptyState, FullPageSpinner, Input, ListGroup, Menu, shortcutTooltip, toast, usePresence } from '@/ui';
import { useCatalog, useCreateWorkflow, useSaveWorkflow, useWorkflow, validateGraph, wfKeys } from './api';
import { draftStore, keepNodePositions, mergeGateChanges, useDraftSession, type DraftSession } from './draft';
import { DraftPanel, GateChangeList, type DraftView } from './DraftPanel';
import { DescribeWorkflowButton } from './DescribeWorkflowDialog';
import { EdgeConfigPanel, NodeConfigPanel } from './ConfigPanel';
import { defaultEdgeOptions, edgeTypes } from './FlowEdge';
import { nodeTypes } from './FlowNode';
import {
  defaultNode,
  flowToGraph,
  graphSignature,
  graphToFlow,
  lockedApprovalIds,
  newEdgeId,
  newNodeId,
  nextPosition,
  nodeSubtitle,
  restyleEdge,
  type HiveFlowEdge,
  type HiveFlowNode,
  graphToWorkflowFile,
} from './graph-utils';
import { formatDateTime, NODE_KIND_META, PALETTE } from './meta';
import { GraphControls, GraphMinimap, GRAPH_MIN_ZOOM, InitialFit, useFitGraph, useKeepInView, useMinimapFits, useMinimapPreference } from './graph-view';
import { RunsList } from './RunsList';
import { StartRunDialog } from './StartRunDialog';
import { LongFlowChip, LongFlowDialog } from './LongFlowSettings';
import { RunWhereDialog } from './RunWhereSettings';
import type { Catalog, GraphIssue, WorkflowDetail } from './types';
import { useQueryClient } from '@tanstack/react-query';
import { PublishButton } from '@/shell';
import { workflowsMessages } from './messages';

const { t: tr } = workflowsMessages;

export function WorkflowEditorPage() {
  const { workflowId } = useParams({ strict: false }) as { workflowId: string };
  const q = useWorkflow(workflowId);
  const catalog = useCatalog();
  if (q.isLoading) return <FullPageSpinner />;
  if (q.error || !q.data) {
    return (
      <EmptyState
        title={tr('workflowNotFound')}
        description={(q.error as Error | null)?.message}
        action={
          <Link to="/workflows" className="text-sm text-accent-hover underline">
            {tr('backToTheList')}
          </Link>
        }
      />
    );
  }
  return (
    <ReactFlowProvider>
      <Editor key={q.data.workflow.id} detail={q.data} catalog={catalog.data} />
    </ReactFlowProvider>
  );
}

/** Placeholder definition for an unsaved draft (nothing on the server yet). */
function draftDetail(session: DraftSession): WorkflowDetail {
  const def = session.response.definition;
  return {
    workflow: {
      id: '',
      orgId: '',
      projectId: def.projectId ?? session.projectId,
      slug: '',
      name: def.name,
      description: def.description,
      version: 0,
      graph: def.graph,
      source: 'custom',
      createdBy: null,
      createdAt: '',
      updatedAt: '',
      sourceRef: null,
      archivedAt: null,
    },
    versions: [],
    issues: session.response.issues,
  };
}

function draftView(response: WorkflowDraftResponse, gateChanges: DraftView['gateChanges']): DraftView {
  return { summary: response.summary, assumptions: response.assumptions, unknowns: response.unknowns, trigger: response.trigger, gateChanges };
}

/**
 * PLQ-528: `/workflows/draft`: the draft from "Describe workflow" in the editor, unsaved. Nothing
 * reaches the server until the person clicks Save (`POST /api/workflows`).
 */
export function WorkflowDraftPage() {
  const session = useDraftSession();
  const catalog = useCatalog();
  // the session the page opened with (a later "Describe workflow" opens a new editor)
  const [opened, setOpened] = useState(session);
  if (!opened && session) setOpened(session);
  const detail = useMemo(() => (opened ? draftDetail(opened) : null), [opened]);
  if (!opened) {
    return (
      <EmptyState
        icon={<Sparkles />}
        title={tr('draft.noDraft')}
        description={tr('draft.noDraftHelp')}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <DescribeWorkflowButton variant="outline" />
            <Link to="/workflows" className="inline-flex h-control-md items-center px-3 text-sm text-link hover:underline">
              {tr('backToTheList')}
            </Link>
          </div>
        }
      />
    );
  }
  return (
    <ReactFlowProvider>
      <Editor detail={detail ?? draftDetail(opened)} catalog={catalog.data} draft={opened} />
    </ReactFlowProvider>
  );
}

function agentNames(catalog: Catalog | undefined): Map<string, string> {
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
}

type Selection = { type: 'node' | 'edge'; id: string } | null;

function Editor({ detail, catalog, draft }: { detail: WorkflowDetail; catalog: Catalog | undefined; draft?: DraftSession }) {
  const isDraft = !!draft;
  const search = useSearch({ strict: false }) as { launch?: boolean; taskId?: string };
  const qc = useQueryClient();
  const names = useMemo(() => agentNames(catalog), [catalog]);
  const initial = useMemo(() => graphToFlow(detail.workflow.graph, { issues: detail.issues, agentNames: names }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [nodes, setNodes, onNodesChange] = useNodesState<HiveFlowNode>(initial.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<HiveFlowEdge>(initial.edges);
  const [name, setName] = useState(detail.workflow.name);
  // a draft is unsaved from the start: Save stays on and leaving asks first
  const [savedSig, setSavedSig] = useState(() => (isDraft ? '' : graphSignature(detail.workflow.graph)));
  const [savedName, setSavedName] = useState(detail.workflow.name);
  const [issues, setIssues] = useState<GraphIssue[]>(detail.issues);
  const [selection, setSelection] = useState<Selection>(null);
  const [launch, setLaunch] = useState(!!search.launch);
  const [showRuns, setShowRuns] = useState(false);
  const [showIssues, setShowIssues] = useState(false);
  const save = useSaveWorkflow(detail.workflow.id);
  const create = useCreateWorkflow();
  const navigate = useNavigate();
  const [view, setView] = useState<DraftView | null>(() => (draft ? draftView(draft.response, []) : null));
  const [showDraft, setShowDraft] = useState(true);
  const [confirmGates, setConfirmGates] = useState(false);
  const leaving = useRef(false);
  // the draft's latest name / description from the server (a refinement may rename it)
  const draftDef = useRef({ name: detail.workflow.name, description: detail.workflow.description });
  const flow = useReactFlow();
  const graph = useMemo(() => flowToGraph(nodes, edges), [nodes, edges]);
  const sig = graphSignature(graph);
  const dirty = sig !== savedSig || name !== savedName;
  const errors = issues.filter((i) => i.level === 'error');
  // saved gates are the team's control points: members may not weaken them (server enforces it)
  const { hasRole, user } = useSession();
  // the minimap: the person's choice, and only where the canvas is wide enough (not on phones, not
  // beside the open panel at laptop widths); the fit keeps every step clear of it and the controls
  const [minimapPref, setMinimapPref] = useMinimapPreference(user.id);
  const minimapFits = useMinimapFits();
  const minimapShown = minimapPref && minimapFits;
  const fit = useFitGraph({ minimap: minimapShown, controlButtons: minimapFits ? 4 : 3 });
  // PLQ-561 (D57): decision points and the workflow's "Decide and report" default
  const decideSupported = useServerCapability('workflow-decide-and-report') === true;
  const [showLongFlow, setShowLongFlow] = useState(false);
  const canSetLongFlow = detail.workflow.createdBy === user.id || hasRole('admin');
  // PLQ-574 (D60, b2): "Where to run" for automatic starts (same people as the long flow default)
  const [showRunWhere, setShowRunWhere] = useState(false);
  // a draft has no saved gates yet: the person edits their own draft freely until it is saved
  const lockedGates = useMemo(() => (isDraft ? new Set<string>() : lockedApprovalIds(detail.workflow.graph, hasRole('admin'))), [isDraft, detail.workflow.graph, hasRole]);
  const savedEdgeIds = useMemo(() => (isDraft ? new Set<string>() : new Set(detail.workflow.graph.edges.map((e) => e.id))), [isDraft, detail.workflow.graph]);

  // live validation (server is the source of truth for rules), debounced
  const validateSeq = useRef(0);
  useEffect(() => {
    const seq = ++validateSeq.current;
    const t = setTimeout(() => {
      validateGraph(graph).then(
        (res) => seq === validateSeq.current && setIssues(res),
        () => {},
      );
    }, 500);
    return () => clearTimeout(t);
  }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps

  // reflect issues + subtitles on nodes without touching the graph signature
  useEffect(() => {
    setNodes((ns) =>
      ns.map((n) => {
        const nodeIssues = issues.filter((i) => i.nodeId === n.id).map((i) => ({ level: i.level, message: i.message }));
        const subtitle = nodeSubtitle({ kind: n.data.kind, config: n.data.config }, { agents: names });
        if (JSON.stringify(nodeIssues) === JSON.stringify(n.data.issues ?? []) && subtitle === n.data.subtitle) return n;
        const { issues: _old, ...rest } = n.data;
        return { ...n, data: { ...rest, subtitle, ...(nodeIssues.length ? { issues: nodeIssues } : {}) } };
      }),
    );
  }, [issues, names, setNodes]);

  // locked gates (and their saved decision paths) cannot be deleted by members
  useEffect(() => {
    setNodes((ns) => ns.map((n) => (n.deletable === !lockedGates.has(n.id) ? n : { ...n, deletable: !lockedGates.has(n.id) })));
    setEdges((es) =>
      es.map((e) => {
        const deletable = !(lockedGates.has(e.source) && savedEdgeIds.has(e.id));
        return e.deletable === deletable ? e : { ...e, deletable };
      }),
    );
  }, [lockedGates, savedEdgeIds, setNodes, setEdges]);

  // warn before leaving with unsaved changes
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  // a draft: leaving inside the app asks first (the browser's own prompt covers reload / close)
  const blocker = useBlocker({ shouldBlockFn: () => isDraft && !leaving.current, enableBeforeUnload: false, withResolver: true });
  // a saved workflow with unsaved edits: leaving inside the app asks too (D63)
  const guard = useLeaveGuard(!isDraft && dirty);

  const saveDraft = useCallback(async () => {
    try {
      const wf = await create.mutateAsync({ name: name.trim() || draftDef.current.name, description: draftDef.current.description, projectId: detail.workflow.projectId, graph });
      leaving.current = true;
      draftStore.set(null);
      toast.success(tr('draft.saved'));
      void navigate({ to: '/workflows/$workflowId', params: { workflowId: wf.id }, replace: true });
    } catch (err) {
      toast.error(tr('couldNotSave'), { description: (err as Error).message });
    }
  }, [create, name, graph, detail.workflow.projectId, navigate]);

  const doSave = useCallback(async () => {
    if (isDraft) {
      // removed or changed gates are shown once more before the draft becomes a workflow
      if (view?.gateChanges.length) setConfirmGates(true);
      else await saveDraft();
      return;
    }
    try {
      const res = await save.mutateAsync({ name, graph });
      setSavedSig(graphSignature(res.workflow.graph));
      setSavedName(res.workflow.name);
      setIssues(res.issues);
      toast.success(res.workflow.version > detail.workflow.version ? tr('versionSaved', { version: res.workflow.version }) : tr('saved'));
    } catch (err) {
      toast.error(tr('couldNotSave'), { description: (err as Error).message });
    }
  }, [isDraft, view, saveDraft, save, name, graph, detail.workflow.version]);

  // Ctrl/Cmd+S
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (dirty) void doSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dirty, doSave]);

  const kindOf = useCallback((id: string) => nodes.find((n) => n.id === id)?.data.kind, [nodes]);

  const onConnect = useCallback(
    (c: Connection) => {
      if (!c.source || !c.target || c.source === c.target) return;
      setEdges((eds) => {
        if (eds.some((e) => e.source === c.source && e.target === c.target)) return eds;
        const sourceKind = kindOf(c.source);
        const siblings = eds.filter((e) => e.source === c.source);
        // sensible defaults: 2nd edge from a gate = reject path, from a condition = "false"
        let condition: string | undefined;
        if (sourceKind === 'approval') condition = siblings.length ? 'reject' : 'approve';
        if (sourceKind === 'condition') condition = siblings.some((s) => s.data?.condition === 'true') ? 'false' : 'true';
        const edge: HiveFlowEdge = {
          id: newEdgeId(
            c.source,
            c.target,
            eds.map((e) => e.id),
          ),
          source: c.source,
          target: c.target,
          data: condition ? { condition } : {},
        };
        return [...eds, restyleEdge(edge, sourceKind)];
      });
    },
    [setEdges, kindOf],
  );

  const addNode = (kind: WorkflowNodeKind) => {
    const anchor = selection?.type === 'node' ? nodes.find((n) => n.id === selection.id) : undefined;
    const id = newNodeId(
      kind,
      nodes.map((n) => n.id),
    );
    const pos = anchor
      ? nextPosition(nodes, anchor.position)
      : (() => {
          const vp = flow.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
          return nodes.length ? nextPosition(nodes) : { x: vp.x - 120, y: vp.y - 30 };
        })();
    const wn = defaultNode(kind, id, pos);
    const node: HiveFlowNode = { id, type: 'hive', position: pos, data: { kind, label: wn.label, config: wn.config, subtitle: nodeSubtitle(wn, { agents: names }) } };
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), { ...node, selected: true }]);
    if (anchor && anchor.data.kind !== 'end') onConnect({ source: anchor.id, target: id, sourceHandle: null, targetHandle: null });
    setSelection({ type: 'node', id });
  };

  const updateNode = (id: string, patch: { label?: string; config?: JsonObject }) => {
    setNodes((ns) =>
      ns.map((n) =>
        n.id === id
          ? {
              ...n,
              data: {
                ...n.data,
                ...(patch.label !== undefined ? { label: patch.label } : {}),
                ...(patch.config ? { config: patch.config, subtitle: nodeSubtitle({ kind: n.data.kind, config: patch.config }, { agents: names }) } : {}),
              },
            }
          : n,
      ),
    );
  };

  const updateEdge = (id: string, patch: { condition?: string; customLabel?: string }) => {
    setEdges((eds) =>
      eds.map((e) => {
        if (e.id !== id) return e;
        const data = { ...e.data };
        if (patch.condition !== undefined) {
          if (patch.condition) data.condition = patch.condition;
          else delete data.condition;
        }
        if (patch.customLabel !== undefined) {
          if (patch.customLabel) data.customLabel = patch.customLabel;
          else delete data.customLabel;
        }
        return restyleEdge({ ...e, data }, kindOf(e.source));
      }),
    );
  };

  const removeSelection = () => {
    if (!selection) return;
    if (selection.type === 'node') {
      setNodes((ns) => ns.filter((n) => n.id !== selection.id));
      setEdges((eds) => eds.filter((e) => e.source !== selection.id && e.target !== selection.id));
    } else setEdges((eds) => eds.filter((e) => e.id !== selection.id));
    setSelection(null);
  };

  const restoreVersion = async (version: number) => {
    try {
      const res = await qc.fetchQuery({
        queryKey: wfKeys.version(detail.workflow.id, version),
        queryFn: () => api.get<{ version: { graph: WorkflowGraph } }>(`/api/workflows/${detail.workflow.id}/versions/${version}`).then((r) => r.version),
      });
      const next = graphToFlow(res.graph, { agentNames: names });
      setNodes(next.nodes);
      setEdges(next.edges);
      setSelection(null);
      window.requestAnimationFrame(() => void fit({ duration: 300 }));
      toast.info(tr('versionLoaded', { version }), { description: tr('saveToCreateANew') });
    } catch (err) {
      toast.error(tr('couldNotLoadTheVersion'), { description: (err as Error).message });
    }
  };

  const focusNode = (nodeId: string) => {
    const n = nodes.find((x) => x.id === nodeId);
    if (!n) return;
    setSelection({ type: 'node', id: nodeId });
    setNodes((ns) => ns.map((x) => (x.selected === (x.id === nodeId) ? x : { ...x, selected: x.id === nodeId })));
    void flow.setCenter(n.position.x + 120, n.position.y + 30, { zoom: 1, duration: 300 });
  };

  /** A refinement replaces the draft graph; nodes that stay keep their place on the canvas. */
  const applyRefinement = (response: WorkflowDraftResponse) => {
    const next = keepNodePositions(response.definition.graph, nodes);
    const gateChanges = mergeGateChanges(view?.gateChanges ?? [], response.gateChanges, next);
    const changed = new Set(gateChanges.filter((c) => c.change === 'changed').map((c) => c.nodeId));
    const flowGraph = graphToFlow(next, { issues: response.issues, agentNames: names });
    setNodes(flowGraph.nodes.map((n) => (changed.has(n.id) ? { ...n, data: { ...n.data, gateChanged: true } } : n)));
    setEdges(flowGraph.edges);
    setIssues(response.issues);
    setSelection(null);
    setView(draftView(response, gateChanges));
    // the name follows the draft unless the person typed their own
    if (name === draftDef.current.name) setName(response.definition.name);
    draftDef.current = { name: response.definition.name, description: response.definition.description };
    if (response.gateChanges.length) toast.warning(tr('draft.gateChangesToast', { count: response.gateChanges.length }));
    else toast.success(tr('draft.refined'));
  };

  const selectedNode = selection?.type === 'node' ? nodes.find((n) => n.id === selection.id) : undefined;
  const selectedEdge = selection?.type === 'edge' ? edges.find((e) => e.id === selection.id) : undefined;
  const panelOpen = !!(selectedNode || selectedEdge);
  // the selected step stays in view when the panel narrows the canvas, and never under the minimap
  useKeepInView(selectedNode?.id ?? null, minimapShown);
  const draftPanel =
    draft && view ? (
      <DraftPanel
        session={draft}
        view={view}
        issues={issues}
        nodeLabel={(id) => nodes.find((n) => n.id === id)?.data.label}
        onSelectNode={focusNode}
        currentGraph={() => graph}
        onRefined={applyRefinement}
        onClose={() => setShowDraft(false)}
      />
    ) : null;
  const draftPanelOpen = !!draftPanel && showDraft && !panelOpen;
  // the editor's own side panel (D61) slides in and out; while it leaves it keeps showing what it had
  const sidePanelOpen = panelOpen || draftPanelOpen;
  const sidePanel = usePresence<HTMLElement>(sidePanelOpen);
  const sidePanelLabel = selectedEdge ? tr('connection') : panelOpen ? tr('stepSettings') : tr('draft.panelTitle');

  const configPanels = (
    <>
      {selectedNode && (
        <NodeConfigPanel
          locked={lockedGates.has(selectedNode.id)}
          node={selectedNode}
          catalog={catalog}
          nodeIds={nodes.map((n) => n.id)}
          incomingCount={edges.filter((e) => e.target === selectedNode.id).length}
          onChange={(patch) => updateNode(selectedNode.id, patch)}
          onDelete={removeSelection}
          onClose={() => setSelection(null)}
        />
      )}
      {selectedEdge && (
        <EdgeConfigPanel
          locked={lockedGates.has(selectedEdge.source) && savedEdgeIds.has(selectedEdge.id)}
          edge={selectedEdge}
          sourceKind={kindOf(selectedEdge.source)}
          onChange={(patch) => updateEdge(selectedEdge.id, patch)}
          onDelete={removeSelection}
          onClose={() => setSelection(null)}
        />
      )}
    </>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* toolbar: one compact row from ~760 px of editor width (a laptop with the sidebar open); the
          secondary actions turn into icons with tooltips as it narrows, the workflow settings live in
          the "…" menu, Save stays the rightmost primary (DESIGN.md "Editors that are tools") */}
      <div data-editor-toolbar className="@container shrink-0 border-b border-border-faint px-3 py-1.5 sm:px-4">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <div className="flex min-w-0 flex-1 basis-64 items-center gap-2">
            <Link
              to="/workflows"
              className="grid size-control-sm shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-ring"
              aria-label={tr('backToTheWorkflowList')}
              title={tr('backToTheWorkflowList')}
            >
              <ArrowLeft className="size-4" />
            </Link>
            <Input aria-label={tr('workflowName')} controlSize="sm" value={name} onChange={(e) => setName(e.target.value)} className="w-auto max-w-64 min-w-24 flex-1 font-medium" />
            <span className="flex min-w-0 shrink-0 items-center gap-1.5">
              {isDraft ? <Badge>{tr('draft.unsavedDraft')}</Badge> : <Badge>v{detail.workflow.version}</Badge>}
              {detail.workflow.source === 'marketplace' && (
                <Badge title={tr('anUpdateFromTheMarketplace')} className="hidden @4xl:inline-flex">
                  <Store className="size-3" /> Marketplace
                </Badge>
              )}
              {!isDraft && detail.workflow.longFlow && (
                <span className="hidden @4xl:inline-flex">
                  <LongFlowChip />
                </span>
              )}
              <button type="button" onClick={() => setShowIssues(true)} className="rounded-md focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring" aria-haspopup="dialog">
                <Badge tone={errors.length ? 'danger' : issues.length ? 'warning' : 'success'} className="cursor-pointer hover:ring-border-strong">
                  {errors.length ? tr('errorsCount', { count: errors.length }) : issues.length ? tr('issuesCount', { count: issues.length }) : tr('valid')}
                </Badge>
              </button>
            </span>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {isDraft && !draftPanelOpen && (
              <Button variant="ghost" size="sm" icon={<Sparkles className="size-4" />} onClick={() => (setSelection(null), setShowDraft(true))}>
                {tr('draft.panelTitle')}
              </Button>
            )}
            {!isDraft && (
              <>
                <Button variant="ghost" size="sm" icon={<ListChecks className="size-4" />} onClick={() => setShowRuns(true)} aria-label={tr('runs')} title={tr('runs')}>
                  <span className="hidden @3xl:inline">{tr('runs')}</span>
                </Button>
                <Menu
                  align="end"
                  trigger={(p) => (
                    <Button {...p} variant="ghost" size="sm" icon={<History className="size-4" />} aria-label={tr('versions')} title={tr('versions')}>
                      <span className="hidden @3xl:inline">{tr('versions')}</span>
                    </Button>
                  )}
                  items={[
                    { type: 'label', label: tr('restoreVersion') },
                    ...detail.versions.map((v) => ({
                      label: `v${v.version}${v.note ? `: ${v.note}` : ''}`,
                      hint: formatDateTime(v.createdAt),
                      onSelect: () => void restoreVersion(v.version),
                    })),
                  ]}
                />
                <Menu
                  align="end"
                  trigger={(p) => (
                    <Button {...p} variant="ghost" size="icon-sm" aria-label={tr('moreActions')} title={tr('moreActions')}>
                      <MoreHorizontal className="size-4" />
                    </Button>
                  )}
                  items={[
                    ...(decideSupported
                      ? [{ label: tr('longFlow.button'), icon: <Gauge />, ...(detail.workflow.longFlow ? { hint: tr('longFlow.chip') } : {}), onSelect: () => setShowLongFlow(true) }]
                      : []),
                    { label: tr('runWhere.button'), icon: <Laptop />, onSelect: () => setShowRunWhere(true) },
                  ]}
                />
                <span className="mx-1 h-4 w-px bg-border" aria-hidden />
                <PublishButton
                  kind="workflow"
                  slug={detail.workflow.slug}
                  name={detail.workflow.name}
                  disabledReason={
                    detail.workflow.source === 'marketplace'
                      ? tr('thisWorkflowComesFromThe')
                      : dirty
                        ? tr('saveTheChangesBeforePublishing')
                        : errors.length
                          ? tr('fixTheErrorsBeforePublishing')
                          : undefined
                  }
                  build={() => ({
                    kind: 'workflow',
                    slug: detail.workflow.slug,
                    name: detail.workflow.name,
                    description: detail.workflow.description,
                    category: 'workflow',
                    content: JSON.stringify(graphToWorkflowFile(detail.workflow.graph, new Map((catalog?.agents ?? []).map((a) => [a.id, a.slug]))), null, 2),
                  })}
                />
                <Button
                  variant="outline"
                  size="sm"
                  icon={<Play className="size-4" />}
                  disabled={dirty || errors.length > 0}
                  aria-label={tr('run2')}
                  title={dirty ? tr('saveTheChangesBeforeRunning') : errors.length ? tr('fixTheErrorsBeforeRunning') : tr('run2')}
                  onClick={() => setLaunch(true)}
                >
                  <span className="hidden @md:inline">{tr('run2')}</span>
                </Button>
              </>
            )}
            <Button
              variant="primary"
              size="sm"
              icon={<Save className="size-4" />}
              disabled={!dirty}
              loading={save.isPending || create.isPending}
              onClick={() => void doSave()}
              title={shortcutTooltip(tr('save'), 'mod+s')}
            >
              {tr('save')}
            </Button>
          </div>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col md:flex-row">
        {/* palette */}
        <div className="flex shrink-0 gap-1.5 overflow-x-auto border-b border-border-faint px-3 py-2 scrollbar-thin md:w-44 md:flex-col md:gap-0.5 md:overflow-y-auto md:border-r md:border-b-0 md:p-2">
          <p className="hidden px-2 pt-1 pb-1.5 text-xs font-medium text-muted md:block">{tr('addStep')}</p>
          {PALETTE.filter((kind) => kind !== 'decision' || decideSupported).map((kind) => {
            const meta = NODE_KIND_META[kind];
            const Icon = meta.icon;
            return (
              <button
                key={kind}
                type="button"
                onClick={() => addNode(kind)}
                title={meta.description}
                className="flex h-control-md shrink-0 items-center gap-2 rounded-lg border border-border px-2 text-left text-sm text-fg transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring md:w-full md:border-transparent"
              >
                <span className={cn('grid size-5 shrink-0 place-items-center rounded-md [&>svg]:size-3', meta.chip)}>
                  <Icon />
                </span>
                <span className="truncate whitespace-nowrap">{meta.label}</span>
              </button>
            );
          })}
          <p className="hidden px-2 pt-3 text-xs text-pretty text-subtle md:block">{tr('selectANodeAndThe')}</p>
        </div>

        {/* canvas */}
        <div className="relative min-h-[420px] flex-1">
          <ReactFlow<HiveFlowNode, HiveFlowEdge>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            defaultEdgeOptions={defaultEdgeOptions}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeClick={(_, n) => setSelection({ type: 'node', id: n.id })}
            onEdgeClick={(_, e) => setSelection({ type: 'edge', id: e.id })}
            onPaneClick={() => setSelection(null)}
            onNodesDelete={(del) => del.some((d) => d.id === selection?.id) && setSelection(null)}
            minZoom={GRAPH_MIN_ZOOM}
            snapToGrid
            snapGrid={[10, 10]}
            deleteKeyCode={['Delete', 'Backspace']}
            proOptions={{ hideAttribution: true }}
            className="bg-bg"
          >
            <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} />
            <GraphControls fit={() => void fit({ duration: 300 })} minimap={minimapFits ? { shown: minimapPref, onToggle: () => setMinimapPref(!minimapPref) } : undefined} />
            {minimapShown && <GraphMinimap />}
            <InitialFit fit={fit} />
          </ReactFlow>
        </div>

        {/* the selected step's / connection's settings: the editor's own panel docked beside the canvas
            (a bottom sheet on phones); it belongs to the editor, not to the shell (D61) */}
        {sidePanel.mounted && (
          <SidePanelContent open={sidePanelOpen} content={panelOpen ? configPanels : draftPanel}>
            {(content) => (
              <aside
                ref={sidePanel.ref}
                data-state={sidePanel.state}
                inert={!sidePanelOpen}
                aria-label={sidePanelLabel}
                className="absolute inset-x-0 bottom-0 z-10 max-h-[65%] overflow-hidden rounded-t-2xl border-t border-border bg-surface shadow-pop max-md:motion-sheet md:static md:max-h-none md:w-96 md:motion-drawer-right md:rounded-none md:border-t-0 md:border-l md:border-border-faint md:bg-bg md:shadow-none"
              >
                {content}
              </aside>
            )}
          </SidePanelContent>
        )}
      </div>

      <Dialog open={showIssues} onClose={() => setShowIssues(false)} title={tr('workflowValidation')} size="md">
        {issues.length === 0 ? (
          <p className="text-sm text-muted">{tr('noProblemsFound')}</p>
        ) : (
          <ListGroup>
            {issues.map((i, k) => (
              <li key={k}>
                <button
                  type="button"
                  className="flex min-h-control-lg w-full items-start gap-2 px-3 py-2 text-left text-sm text-fg transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  onClick={() => {
                    if (i.nodeId) {
                      setSelection({ type: 'node', id: i.nodeId });
                      const n = nodes.find((x) => x.id === i.nodeId);
                      if (n) void flow.setCenter(n.position.x + 120, n.position.y + 30, { zoom: 1, duration: 300 });
                    } else if (i.edgeId) setSelection({ type: 'edge', id: i.edgeId });
                    setShowIssues(false);
                  }}
                >
                  <Badge tone={i.level === 'error' ? 'danger' : 'warning'} className="shrink-0">
                    {i.level === 'error' ? tr('draft.issueError') : tr('draft.issueWarning')}
                  </Badge>
                  <span className="min-w-0">{i.message}</span>
                </button>
              </li>
            ))}
          </ListGroup>
        )}
      </Dialog>
      {showLongFlow && !isDraft && (
        <LongFlowDialog open onClose={() => setShowLongFlow(false)} workflowId={detail.workflow.id as Id} current={detail.workflow.longFlow ?? null} canEdit={canSetLongFlow} />
      )}
      {showRunWhere && !isDraft && (
        <RunWhereDialog
          open
          onClose={() => setShowRunWhere(false)}
          workflowId={detail.workflow.id as Id}
          authorId={detail.workflow.createdBy}
          current={detail.workflow.runWhere ?? null}
          canEdit={canSetLongFlow}
        />
      )}
      <Dialog open={showRuns} onClose={() => setShowRuns(false)} title={tr('runs2', { name: detail.workflow.name })} size="lg">
        <RunsList filter={{ workflowId: detail.workflow.id }} showWorkflow={false} />
      </Dialog>
      {!isDraft && (
        <StartRunDialog
          open={launch}
          onClose={() => setLaunch(false)}
          workflow={{ id: detail.workflow.id as Id, name: savedName, projectId: detail.workflow.projectId, graph: detail.workflow.graph, longFlow: detail.workflow.longFlow ?? null }}
          initialTaskId={search.taskId}
        />
      )}
      {guard.dialog}
      {isDraft && (
        <>
          <ConfirmDialog
            open={blocker.status === 'blocked'}
            onClose={() => blocker.reset?.()}
            title={tr('draft.leaveTitle')}
            description={tr('draft.leaveDescription')}
            confirmLabel={tr('draft.leave')}
            danger
            onConfirm={() => {
              draftStore.set(null);
              blocker.proceed?.();
            }}
          />
          <Dialog
            open={confirmGates}
            onClose={() => setConfirmGates(false)}
            title={tr('draft.saveGatesTitle')}
            description={tr('draft.saveGatesDescription')}
            size="md"
            footer={
              <>
                <Button variant="ghost" onClick={() => setConfirmGates(false)}>
                  {tr('cancel')}
                </Button>
                <Button
                  variant="primary"
                  loading={create.isPending}
                  onClick={() => {
                    setConfirmGates(false);
                    void saveDraft();
                  }}
                >
                  {tr('draft.saveAnyway')}
                </Button>
              </>
            }
          >
            <GateChangeList changes={view?.gateChanges ?? []} />
          </Dialog>
        </>
      )}
    </div>
  );
}

/** The side panel's content: the current one while open, the last one while it slides out. */
function SidePanelContent({ open, content, children }: { open: boolean; content: ReactNode; children: (content: ReactNode) => ReactNode }) {
  const [kept, setKept] = useState<ReactNode>(content);
  if (open && kept !== content) setKept(content);
  return children(open ? content : kept);
}
