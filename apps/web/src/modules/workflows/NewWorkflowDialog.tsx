import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { Id } from '@hive/contracts';
import { useSession } from '@/shell';
import { Button, Choice, Dialog, Field, Input, Select, Spinner, Textarea, toast } from '@/ui';
import { useCreateWorkflow, useTemplates } from './api';
import { workflowsMessages } from './messages';

const { t: tr } = workflowsMessages;

export function NewWorkflowDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { projects, project } = useSession();
  const templates = useTemplates();
  const create = useCreateWorkflow();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [templateId, setTemplateId] = useState('agent-approval');
  const [projectId, setProjectId] = useState<Id | ''>(project?.id ?? '');
  const submit = async () => {
    if (!name.trim()) return;
    try {
      const wf = await create.mutateAsync({ name: name.trim(), description, templateId, projectId: projectId || null });
      onClose();
      setName('');
      setDescription('');
      void navigate({ to: '/workflows/$workflowId', params: { workflowId: wf.id } });
    } catch (err) {
      toast.error(tr('couldNotCreateTheWorkflow'), { description: (err as Error).message });
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tr('newWorkflow')}
      size="lg"
      footer={
        <>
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
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={tr('name')}>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('eGFeatureDelivery')} data-autofocus />}</Field>
          <Field label={tr('project')}>
            {(p) => (
              <Select {...p} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">{tr('allProjects')}</option>
                {projects.map((pr) => (
                  <option key={pr.id} value={pr.id}>
                    {pr.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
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
