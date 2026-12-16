import '@xyflow/react/dist/style.css';
import { useMemo, useState } from 'react';
import { Link, useBlocker, useParams, useSearch } from '@tanstack/react-router';
import { ReactFlowProvider, useEdgesState, useNodesState, useReactFlow } from '@xyflow/react';
import { Sparkles } from 'lucide-react';
import { workflowVersionResponseSchema, type WorkflowDraftResponse, errorMessage, optionalErrorMessage } from '@hive/contracts';
import { api, useLeaveGuard, useServerCapability, useSession } from '@/shell';
import { cn, EmptyState, FullPageSpinner, toast } from '@/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCatalog, useWorkflow, wfKeys } from './api';
import { keepNodePositions, mergeGateChanges, useDraftSession, type DraftSession } from './draft';
import { DraftPanel, type DraftView } from './DraftPanel';
import { DescribeWorkflowButton } from './DescribeWorkflowDialog';
import { EdgeConfigPanel, NodeConfigPanel } from './ConfigPanel';
import { flowToGraph, graphSignature, graphToFlow, lockedApprovalIds, type HiveFlowEdge, type HiveFlowNode } from './graph-utils';
import { useFitGraph, useKeepInView, useMinimapFits, useMinimapPreference } from './graph-view';
import type { Catalog, GraphIssue, WorkflowDetail } from './types';
import { workflowsMessages } from './messages';
import { agentNames, draftDetail, draftView, type Selection } from './editor/editor-data';
import { useGraphValidation, useLockedDeletable, useNodeDecorations, useSaveShortcut, useUnloadWarning } from './editor/use-graph-sync';
import { useGraphEdits } from './editor/use-graph-edits';
import { useEditorRefs, useEditorSave, useSavedState } from './editor/use-editor-save';
import { EditorToolbar } from './editor/EditorToolbar';
import { StepPalette } from './editor/StepPalette';
import { useProvidePaletteTarget } from './editor/palette-target';
import { EditorCanvas } from './editor/EditorCanvas';
import { EditorSidePanel } from './editor/EditorSidePanel';
import { IssuesDialog } from './editor/IssuesDialog';
import { DraftDialogs, SavedWorkflowDialogs } from './editor/EditorDialogs';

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
        description={optionalErrorMessage(q.error)}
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

export function WorkflowDraftPage() {
  const session = useDraftSession();
  const catalog = useCatalog();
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

function useFetchVersionGraph(workflowId: string) {
  const qc = useQueryClient();
  return (version: number) =>
    qc.fetchQuery({
      queryKey: wfKeys.version(workflowId, version),
      queryFn: () => api.get(`/api/workflows/${workflowId}/versions/${version}`, workflowVersionResponseSchema).then((r) => r.version),
    });
}

function Editor({ detail, catalog, draft }: { detail: WorkflowDetail; catalog: Catalog | undefined; draft?: DraftSession }) {
  const isDraft = !!draft;
  const search = useSearch({ strict: false }) as { launch?: boolean; taskId?: string };
  const fetchVersion = useFetchVersionGraph(detail.workflow.id);
  const names = useMemo(() => agentNames(catalog), [catalog]);
  const initial = useMemo(() => graphToFlow(detail.workflow.graph, { issues: detail.issues, agentNames: names }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [nodes, setNodes, onNodesChange] = useNodesState<HiveFlowNode>(initial.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<HiveFlowEdge>(initial.edges);
  const [name, setName] = useState(detail.workflow.name);
  const saved = useSavedState(detail, isDraft);
  const [selection, setSelection] = useState<Selection>(null);
  const [launch, setLaunch] = useState(!!search.launch);
  const [showRuns, setShowRuns] = useState(false);
  const [showIssues, setShowIssues] = useState(false);
  const [view, setView] = useState<DraftView | null>(() => (draft ? draftView(draft.response, []) : null));
  const [showDraft, setShowDraft] = useState(true);
  const { leaving, draftDef } = useEditorRefs(detail);
  const flow = useReactFlow();
  const graph = useMemo(() => flowToGraph(nodes, edges), [nodes, edges]);
  const sig = graphSignature(graph);
  const dirty = sig !== saved.savedSig || name !== saved.savedName;
  const { hasRole, user } = useSession();
  const [minimapPref, setMinimapPref] = useMinimapPreference(user.id);
  const minimapFits = useMinimapFits();
  const minimapShown = minimapPref && minimapFits;
  const fit = useFitGraph({ minimap: minimapShown, controlButtons: minimapFits ? 4 : 3 });
  const decideSupported = useServerCapability('workflow-decide-and-report') === true;
  const [showLongFlow, setShowLongFlow] = useState(false);
  const canSetLongFlow = detail.workflow.createdBy === user.id || hasRole('admin');
  const [showRunWhere, setShowRunWhere] = useState(false);
  const lockedGates = useMemo(() => (isDraft ? new Set<string>() : lockedApprovalIds(detail.workflow.graph, hasRole('admin'))), [isDraft, detail.workflow.graph, hasRole]);
  const savedEdgeIds = useMemo(() => (isDraft ? new Set<string>() : new Set(detail.workflow.graph.edges.map((e) => e.id))), [isDraft, detail.workflow.graph]);
  const [issues, setIssues] = useGraphValidation(detail.issues, graph, sig);
  const errors = issues.filter((i) => i.level === 'error');
  useNodeDecorations(issues, names, setNodes);
  useLockedDeletable(lockedGates, savedEdgeIds, setNodes, setEdges);
  useUnloadWarning(dirty);
  const blocker = useBlocker({ shouldBlockFn: () => isDraft && !leaving.current, enableBeforeUnload: false, withResolver: true });
  const guard = useLeaveGuard(!isDraft && dirty);
  const saving = useEditorSave({ detail, isDraft, name, graph, view, draftDef, leaving, setIssues }, saved);
  useSaveShortcut(dirty, saving.doSave);
  const edits = useGraphEdits({ nodes, setNodes, setEdges, names, selection, setSelection, flow });
  const panelCollapsed = useProvidePaletteTarget(decideSupported, edits.addNode);

  const restoreVersion = async (version: number) => {
    try {
      const res = await fetchVersion(version);
      const next = graphToFlow(res.graph, { agentNames: names });
      setNodes(next.nodes);
      setEdges(next.edges);
      setSelection(null);
      window.requestAnimationFrame(() => void fit({ duration: 300 }));
      toast.info(tr('versionLoaded', { version }), { description: tr('saveToCreateANew') });
    } catch (err) {
      toast.error(tr('couldNotLoadTheVersion'), { description: errorMessage(err) });
    }
  };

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
    if (name === draftDef.current.name) setName(response.definition.name);
    draftDef.current = { name: response.definition.name, description: response.definition.description };
    if (response.gateChanges.length) toast.warning(tr('draft.gateChangesToast', { count: response.gateChanges.length }));
    else toast.success(tr('draft.refined'));
  };

  const pickIssue = (i: GraphIssue) => {
    if (i.nodeId) {
      setSelection({ type: 'node', id: i.nodeId });
      const n = nodes.find((x) => x.id === i.nodeId);
      if (n) void flow.setCenter(n.position.x + 120, n.position.y + 30, { zoom: 1, duration: 300 });
    } else if (i.edgeId) setSelection({ type: 'edge', id: i.edgeId });
    setShowIssues(false);
  };

  const selectedNode = selection?.type === 'node' ? nodes.find((n) => n.id === selection.id) : undefined;
  const selectedEdge = selection?.type === 'edge' ? edges.find((e) => e.id === selection.id) : undefined;
  const panelOpen = !!(selectedNode || selectedEdge);
  useKeepInView(selectedNode?.id ?? null, minimapShown);
  const draftPanel =
    draft && view ? (
      <DraftPanel
        session={draft}
        view={view}
        issues={issues}
        nodeLabel={(id) => nodes.find((n) => n.id === id)?.data.label}
        onSelectNode={edits.focusNode}
        currentGraph={() => graph}
        onRefined={applyRefinement}
        onClose={() => setShowDraft(false)}
      />
    ) : null;
  const draftPanelOpen = !!draftPanel && showDraft && !panelOpen;
  const sidePanelOpen = panelOpen || draftPanelOpen;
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
          onChange={(patch) => edits.updateNode(selectedNode.id, patch)}
          onDelete={edits.removeSelection}
          onClose={() => setSelection(null)}
        />
      )}
      {selectedEdge && (
        <EdgeConfigPanel
          locked={lockedGates.has(selectedEdge.source) && savedEdgeIds.has(selectedEdge.id)}
          edge={selectedEdge}
          sourceKind={edits.kindOf(selectedEdge.source)}
          onChange={(patch) => edits.updateEdge(selectedEdge.id, patch)}
          onDelete={edits.removeSelection}
          onClose={() => setSelection(null)}
        />
      )}
    </>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <EditorToolbar
        detail={detail}
        catalog={catalog}
        isDraft={isDraft}
        name={name}
        onName={setName}
        issues={issues}
        errors={errors}
        dirty={dirty}
        saving={saving.save.isPending || saving.create.isPending}
        decideSupported={decideSupported}
        showDraftButton={isDraft && !draftPanelOpen}
        onShowDraft={() => (setSelection(null), setShowDraft(true))}
        onShowIssues={() => setShowIssues(true)}
        onShowRuns={() => setShowRuns(true)}
        onRestoreVersion={(v) => void restoreVersion(v)}
        onLongFlow={() => setShowLongFlow(true)}
        onRunWhere={() => setShowRunWhere(true)}
        onLaunch={() => setLaunch(true)}
        onSave={() => void saving.doSave()}
      />

      <div className="relative flex min-h-0 flex-1 flex-col md:flex-row">
        <StepPalette decideSupported={decideSupported} onAdd={edits.addNode} className={cn(!panelCollapsed && 'md:hidden')} />
        <EditorCanvas
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={edits.onConnect}
          selection={selection}
          onSelect={setSelection}
          fit={fit}
          minimapPref={minimapPref}
          minimapFits={minimapFits}
          onMinimapPref={setMinimapPref}
        />
        <EditorSidePanel open={sidePanelOpen} label={sidePanelLabel} content={panelOpen ? configPanels : draftPanel} />
      </div>

      <IssuesDialog open={showIssues} issues={issues} onPick={pickIssue} onClose={() => setShowIssues(false)} />
      <SavedWorkflowDialogs
        detail={detail}
        isDraft={isDraft}
        canEdit={canSetLongFlow}
        savedName={saved.savedName}
        taskId={search.taskId}
        showLongFlow={showLongFlow}
        showRunWhere={showRunWhere}
        showRuns={showRuns}
        launch={launch}
        onCloseLongFlow={() => setShowLongFlow(false)}
        onCloseRunWhere={() => setShowRunWhere(false)}
        onCloseRuns={() => setShowRuns(false)}
        onCloseLaunch={() => setLaunch(false)}
        guardDialog={guard.dialog}
      />
      {isDraft && (
        <DraftDialogs
          blocked={blocker.status === 'blocked'}
          onStay={() => blocker.reset?.()}
          onLeave={() => blocker.proceed?.()}
          confirmGates={saving.confirmGates}
          onCloseGates={() => saving.setConfirmGates(false)}
          saving={saving.create.isPending}
          onSaveAnyway={() => {
            saving.setConfirmGates(false);
            void saving.saveDraft();
          }}
          view={view}
        />
      )}
    </div>
  );
}
