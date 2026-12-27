import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Sparkles } from 'lucide-react';
import { useSession } from '@/shell';
import { Button, Choice, Dialog, Field, Input, Spinner, Textarea, toast } from '@/ui';
import { useCreateWorkflow, useTemplates } from './api';
import { DescribeWorkflowDialog } from './DescribeWorkflowDialog';
import { workflowsMessages } from './messages';
import { errorMessage } from '@hive/contracts';

const { t: tr } = workflowsMessages;

export function NewWorkflowDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { project } = useSession();
  const templates = useTemplates();
  const create = useCreateWorkflow();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [describing, setDescribing] = useState(false);
  const [templateId, setTemplateId] = useState('agent-approval');
  const submit = async () => {
    if (!name.trim()) return;
    try {
      const wf = await create.mutateAsync({ name: name.trim(), description, templateId, projectId: project?.id ?? null });
      onClose();
      setName('');
      setDescription('');
      void navigate({ to: '/workflows/$workflowId', params: { workflowId: wf.id } });
    } catch (err) {
      toast.error(tr('couldNotCreateTheWorkflow'), { description: errorMessage(err) });
    }
  };
  const describe = () => {
    onClose();
    setDescribing(true);
  };
  if (describing) return <DescribeWorkflowDialog open onClose={() => setDescribing(false)} />;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tr('newWorkflow')}
      size="lg"
      footer={
        <>
          <Button variant="ghost" className="mr-auto" icon={<Sparkles className="size-4" />} onClick={describe}>
            {tr('draft.describeWorkflow')}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            {tr('cancel')}
          </Button>
          <Button variant="primary" loading={create.isPending} disabled={!name.trim()} onClick={() => void submit()}>
            {tr('createAndOpenTheEditor')}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={tr('name')}>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('eGFeatureDelivery')} data-autofocus />}</Field>
        <Field label={tr('description')}>{(p) => <Textarea {...p} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
        <div className="space-y-2">
          <span className="text-small font-medium text-muted">{tr('template')}</span>
          {templates.isLoading ? (
            <Spinner />
          ) : (
            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={tr('template')}>
              {(templates.data ?? []).map((t) => (
                <Choice key={t.id} checked={templateId === t.id} onChange={() => setTemplateId(t.id)} className="gap-1">
                  <span className="text-sm font-medium">{t.name}</span>
                  <span className="text-small text-muted">{t.description}</span>
                  <span className="font-mono text-xs text-subtle">{tr('nodes', { count: t.graph.nodes.length })}</span>
                </Choice>
              ))}
            </div>
          )}
        </div>
      </form>
    </Dialog>
  );
}
