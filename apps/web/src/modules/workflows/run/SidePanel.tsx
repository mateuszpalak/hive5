import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { FileText, Plus } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { ModuleSlot, slotEntries } from '@/shell';
import { Button, Dialog, Field, Input, ListGroup, ListRow, Markdown, Tabs, Textarea, toast } from '@/ui';
import { useAddArtifact } from '../api';
import { workflowsMessages } from '../messages';
import type { Artifact, Catalog, RunDetail } from '../types';
import { GateFooterContext } from './gate-actions';
import { JsonBlock, StepDetails } from './StepDetails';
import { errorMessage } from '@hive/contracts';

const { t: tr } = workflowsMessages;

type PanelTab = 'step' | 'artifacts' | 'context' | 'decisions';

export function SidePanel({ detail, nodeId, catalog }: { detail: RunDetail; nodeId: string | null; catalog: Catalog | undefined }) {
  const [tab, setTab] = useState<PanelTab>('step');
  useEffect(() => {
    if (nodeId) setTab('step');
  }, [nodeId]);
  const run = detail.run;
  const decisions = Boolean(run.longFlow || run.revisionOf) && slotEntries('workflow.run.decisions').length > 0;
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  return (
    <GateFooterContext.Provider value={tab === 'step' ? footer : null}>
      <Tabs<PanelTab>
        className="shrink-0 border-b border-line px-3"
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
      <div ref={setFooter} className="shrink-0 border-t border-line bg-panel empty:hidden" />
    </GateFooterContext.Provider>
  );
}

function ArtifactsTab({ detail }: { detail: RunDetail }) {
  const [adding, setAdding] = useState(false);
  const [preview, setPreview] = useState<Artifact | null>(null);
  return (
    <div className="space-y-3">
      {detail.artifacts.length === 0 && <p className="text-sm text-muted">{tr('theStepsHaveNotSaved')}</p>}
      {detail.artifacts.length > 0 && (
        <ListGroup>
          {detail.artifacts.map((a) => (
            <ListRow
              key={a.id}
              leading={<FileText className="text-muted" />}
              title={a.title}
              description={
                <span className="font-mono text-xs text-subtle">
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
      toast.error(tr('couldNotAddTheArtifact'), { description: errorMessage(err) });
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
