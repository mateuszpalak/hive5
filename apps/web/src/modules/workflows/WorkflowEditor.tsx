import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearch } from '@tanstack/react-router';
import { Background, BackgroundVariant, Controls, MiniMap, ReactFlow, ReactFlowProvider, useEdgesState, useNodesState, useReactFlow, type Connection } from '@xyflow/react';
import { AlertTriangle, ArrowLeft, CheckCircle2, History, Play, Save, Store } from 'lucide-react';
import type { Id, JsonObject, WorkflowGraph, WorkflowNodeKind } from '@hive/contracts';
import { api, RightPanel, useRightSidebarOpen, useSession } from '@/shell';
import { Badge, Button, cn, Dialog, EmptyState, FullPageSpinner, Input, Menu, toast } from '@/ui';
import { useCatalog, useSaveWorkflow, useWorkflow, validateGraph, wfKeys } from './api';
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
import { RunsList } from './RunsList';
import { StartRunDialog } from './StartRunDialog';
import type { Catalog, GraphIssue, WorkflowDetail } from './types';
import { useQueryClient } from '@tanstack/react-query';
import { PublishButton } from '@/shell';

export function WorkflowEditorPage() {
  const { workflowId } = useParams({ strict: false }) as { workflowId: string };
  const q = useWorkflow(workflowId);
  const catalog = useCatalog();
  if (q.isLoading) return <FullPageSpinner />;
  if (q.error || !q.data) {
    return (
      <EmptyState
        title="Nie znaleziono workflow"
        description={(q.error as Error | null)?.message}
        action={
          <Link to="/workflows" className="text-sm text-accent-hover underline">
            Wróć do listy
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

function Editor({ detail, catalog }: { detail: WorkflowDetail; catalog: Catalog | undefined }) {
  const search = useSearch({ strict: false }) as { launch?: boolean; taskId?: string };
  const qc = useQueryClient();
  const names = useMemo(() => agentNames(catalog), [catalog]);
  const initial = useMemo(() => graphToFlow(detail.workflow.graph, { issues: detail.issues, agentNames: names }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [nodes, setNodes, onNodesChange] = useNodesState<HiveFlowNode>(initial.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<HiveFlowEdge>(initial.edges);
  const [name, setName] = useState(detail.workflow.name);
  const [savedSig, setSavedSig] = useState(() => graphSignature(detail.workflow.graph));
  const [savedName, setSavedName] = useState(detail.workflow.name);
  const [issues, setIssues] = useState<GraphIssue[]>(detail.issues);
  const [selection, setSelection] = useState<Selection>(null);
  const [launch, setLaunch] = useState(!!search.launch);
  const [showRuns, setShowRuns] = useState(false);
  const [showIssues, setShowIssues] = useState(false);
  const save = useSaveWorkflow(detail.workflow.id);
  const flow = useReactFlow();
  const graph = useMemo(() => flowToGraph(nodes, edges), [nodes, edges]);
  const sig = graphSignature(graph);
  const dirty = sig !== savedSig || name !== savedName;
  const errors = issues.filter((i) => i.level === 'error');
  // saved gates are the team's control points: members may not weaken them (server enforces it)
  const { hasRole } = useSession();
  const lockedGates = useMemo(() => lockedApprovalIds(detail.workflow.graph, hasRole('admin')), [detail.workflow.graph, hasRole]);
  const savedEdgeIds = useMemo(() => new Set(detail.workflow.graph.edges.map((e) => e.id)), [detail.workflow.graph]);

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

  const doSave = useCallback(async () => {
    try {
      const res = await save.mutateAsync({ name, graph });
      setSavedSig(graphSignature(res.workflow.graph));
      setSavedName(res.workflow.name);
      setIssues(res.issues);
      toast.success(res.workflow.version > detail.workflow.version ? `Zapisano wersję ${res.workflow.version}` : 'Zapisano');
    } catch (err) {
      toast.error('Nie udało się zapisać', { description: (err as Error).message });
    }
  }, [save, name, graph, detail.workflow.version]);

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
      window.requestAnimationFrame(() => void flow.fitView({ padding: 0.2, duration: 300 }));
      toast.info(`Wczytano wersję ${version}`, { description: 'Zapisz, aby utworzyć z niej nową wersję.' });
    } catch (err) {
      toast.error('Nie udało się wczytać wersji', { description: (err as Error).message });
    }
  };

  const selectedNode = selection?.type === 'node' ? nodes.find((n) => n.id === selection.id) : undefined;
  const selectedEdge = selection?.type === 'edge' ? edges.find((e) => e.id === selection.id) : undefined;
  const panelOpen = !!(selectedNode || selectedEdge);
  const inSidebar = useRightSidebarOpen();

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
      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-2 sm:px-4">
        <Link to="/workflows" className="grid size-9 place-items-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg" aria-label="Wróć do listy workflow">
          <ArrowLeft className="size-4" />
        </Link>
        <Input aria-label="Nazwa workflow" value={name} onChange={(e) => setName(e.target.value)} className="w-full max-w-xs flex-1 font-semibold sm:w-auto" />
        <Badge>v{detail.workflow.version}</Badge>
        {detail.workflow.source === 'marketplace' && (
          <Badge title="Aktualizacja z Marketplace nadpisze lokalne zmiany">
            <Store className="size-3" /> Marketplace
          </Badge>
        )}
        <button
          type="button"
          onClick={() => setShowIssues(true)}
          className={cn(
            'inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium',
            errors.length ? 'bg-danger-soft text-danger' : issues.length ? 'bg-accent-soft text-warning' : 'bg-success-soft text-success',
          )}
        >
          {issues.length ? <AlertTriangle className="size-3.5" /> : <CheckCircle2 className="size-3.5" />}
          {errors.length ? `${errors.length} błędów` : issues.length ? `${issues.length} uwag` : 'Poprawny'}
        </button>
        <div className="ml-auto flex items-center gap-2">
          <Menu
            align="end"
            trigger={(p) => (
              <Button {...p} variant="ghost" size="sm" icon={<History className="size-4" />}>
                <span className="hidden md:inline">Wersje</span>
              </Button>
            )}
            items={[
              { type: 'label', label: 'Przywróć wersję' },
              ...detail.versions.map((v) => ({
                label: `v${v.version}${v.note ? ` — ${v.note}` : ''}`,
                hint: formatDateTime(v.createdAt),
                onSelect: () => void restoreVersion(v.version),
              })),
            ]}
          />
          <Button variant="ghost" size="sm" onClick={() => setShowRuns(true)}>
            Przebiegi
          </Button>
          <PublishButton
            kind="workflow"
            slug={detail.workflow.slug}
            name={detail.workflow.name}
            disabledReason={
              detail.workflow.source === 'marketplace'
                ? 'Workflow pochodzi z marketplace — zduplikuj go, aby opublikować własną wersję'
                : dirty
                  ? 'Zapisz zmiany przed publikacją'
                  : errors.length
                    ? 'Popraw błędy przed publikacją'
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
            title={dirty ? 'Zapisz zmiany przed uruchomieniem' : errors.length ? 'Popraw błędy przed uruchomieniem' : undefined}
            onClick={() => setLaunch(true)}
          >
            Uruchom
          </Button>
          <Button variant="primary" size="sm" icon={<Save className="size-4" />} disabled={!dirty} loading={save.isPending} onClick={() => void doSave()}>
            Zapisz
          </Button>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col md:flex-row">
        {/* palette */}
        <div className="flex shrink-0 gap-1.5 overflow-x-auto border-b border-border bg-surface p-2 scrollbar-thin md:w-48 md:flex-col md:overflow-y-auto md:border-r md:border-b-0">
          <p className="hidden px-1 pb-1 text-xs font-semibold uppercase tracking-wide text-subtle md:block">Dodaj krok</p>
          {PALETTE.map((kind) => {
            const meta = NODE_KIND_META[kind];
            const Icon = meta.icon;
            return (
              <button
                key={kind}
                type="button"
                onClick={() => addNode(kind)}
                title={meta.description}
                className="flex shrink-0 items-center gap-2 rounded-lg border border-border bg-surface px-2.5 py-2 text-left text-sm transition-colors hover:border-accent hover:bg-surface-2 md:w-full"
              >
                <span className={cn('grid size-6 place-items-center rounded-md [&>svg]:size-3.5', meta.chip)}>
                  <Icon />
                </span>
                <span className="whitespace-nowrap">{meta.label}</span>
              </button>
            );
          })}
          <p className="hidden px-1 pt-2 text-[11px] leading-snug text-subtle md:block">Zaznacz węzeł, a nowy krok zostanie dodany pod nim i połączony. Przeciągnij uchwyt, aby połączyć kroki.</p>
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
            fitView
            fitViewOptions={{ padding: 0.2, maxZoom: 1.1 }}
            minZoom={0.2}
            snapToGrid
            snapGrid={[10, 10]}
            deleteKeyCode={['Delete', 'Backspace']}
            proOptions={{ hideAttribution: true }}
            className="bg-bg"
          >
            <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} />
            <Controls showInteractive={false} position="bottom-left" />
            <MiniMap pannable zoomable className="!hidden md:!block" nodeStrokeWidth={2} />
          </ReactFlow>
        </div>

        {/* the selected step's / connection's settings: in the right sidebar while it's open (PLQ-444),
            otherwise beside the canvas (a bottom sheet on phones) */}
        {inSidebar ? (
          <RightPanel title={selectedEdge ? 'Połączenie' : 'Ustawienia kroku'}>
            {panelOpen ? <div className="-m-4">{configPanels}</div> : <p className="text-sm text-muted">Zaznacz krok albo połączenie na schemacie, żeby je edytować.</p>}
          </RightPanel>
        ) : (
          panelOpen && (
            <aside className="absolute inset-x-0 bottom-0 z-10 max-h-[65%] overflow-hidden rounded-t-2xl border-t border-border bg-surface shadow-pop md:static md:max-h-none md:w-96 md:rounded-none md:border-t-0 md:border-l md:shadow-none">
              {configPanels}
            </aside>
          )
        )}
      </div>

      <Dialog open={showIssues} onClose={() => setShowIssues(false)} title="Walidacja workflow" size="md">
        {issues.length === 0 ? (
          <p className="text-sm text-muted">Nie znaleziono problemów.</p>
        ) : (
          <ul className="space-y-1.5">
            {issues.map((i, k) => (
              <li key={k}>
                <button
                  type="button"
                  className={cn('w-full rounded-md px-3 py-2 text-left text-sm', i.level === 'error' ? 'bg-danger-soft text-danger' : 'bg-accent-soft text-warning')}
                  onClick={() => {
                    if (i.nodeId) {
                      setSelection({ type: 'node', id: i.nodeId });
                      const n = nodes.find((x) => x.id === i.nodeId);
                      if (n) void flow.setCenter(n.position.x + 120, n.position.y + 30, { zoom: 1, duration: 300 });
                    } else if (i.edgeId) setSelection({ type: 'edge', id: i.edgeId });
                    setShowIssues(false);
                  }}
                >
                  {i.message}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Dialog>
      <Dialog open={showRuns} onClose={() => setShowRuns(false)} title={`Przebiegi: ${detail.workflow.name}`} size="lg">
        <RunsList filter={{ workflowId: detail.workflow.id }} showWorkflow={false} />
      </Dialog>
      <StartRunDialog
        open={launch}
        onClose={() => setLaunch(false)}
        workflow={{ id: detail.workflow.id as Id, name: savedName, projectId: detail.workflow.projectId, graph: detail.workflow.graph }}
        initialTaskId={search.taskId}
      />
    </div>
  );
}
