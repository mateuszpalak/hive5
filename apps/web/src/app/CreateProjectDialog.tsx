import { projectResponseSchema, errorMessage } from '@hive/contracts';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { coreKeys } from '@/lib/query';
import { Button, Dialog, Field, Input, Textarea, toast } from '@/ui';
import { useSession } from './session';
import { projectMessages } from './project.messages';

export function CreateProjectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { org, setProject } = useSession();
  const { t } = projectMessages.useT();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const create = useMutation({
    mutationFn: () => api.post('/api/projects', { name, description }, projectResponseSchema),
    onSuccess: ({ project }) => {
      void qc.invalidateQueries({ queryKey: coreKeys.projects(org.id) });
      setProject(project.id);
      toast.success(t('create.done', { name: project.name }));
      setName('');
      setDescription('');
      onClose();
    },
    onError: (err) => toast.error(t('create.failed'), { description: errorMessage(err) }),
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('create.title')}
      description={t('create.description')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" loading={create.isPending} disabled={!name.trim()} onClick={() => create.mutate()}>
            {t('create.submit')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={t('name')}>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('namePlaceholder')} data-autofocus />}</Field>
        <Field label={t('description')}>{(p) => <Textarea {...p} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}
