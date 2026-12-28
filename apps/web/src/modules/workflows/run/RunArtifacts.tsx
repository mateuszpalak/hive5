import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { FileText, Plus } from 'lucide-react';
import { errorMessage, type Id } from '@hive/contracts';
import { Button, Dialog, Field, Input, ListGroup, ListRow, Markdown, Textarea, toast } from '@/ui';
import { useAddArtifact } from '../api';
import { workflowsMessages } from '../messages';
import type { Artifact, RunDetail } from '../types';

const { t: tr } = workflowsMessages;

export function RunArtifacts({ detail }: { detail: RunDetail }) {
  const [adding, setAdding] = useState(false);
  const [preview, setPreview] = useState<Artifact | null>(null);
  return (
    <div className="space-y-3">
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
