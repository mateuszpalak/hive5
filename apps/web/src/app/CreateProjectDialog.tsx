import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Project } from '@hive/contracts';
import { api } from '@/lib/api';
import { coreKeys } from '@/lib/query';
import { Button, Dialog, Field, Input, Textarea, toast } from '@/ui';
import { useSession } from './session';

/** „Nowy projekt” — from the project switcher, the Zadania sidebar and Settings. */
export function CreateProjectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { org, setProject } = useSession();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const create = useMutation({
    mutationFn: () => api.post<{ project: Project }>('/api/projects', { name, description }),
    onSuccess: ({ project }) => {
      void qc.invalidateQueries({ queryKey: coreKeys.projects(org.id) });
      setProject(project.id);
      toast.success(`Utworzono projekt ${project.name}`);
      setName('');
      setDescription('');
      onClose();
    },
    onError: (err) => toast.error('Nie udało się utworzyć projektu', { description: (err as Error).message }),
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Nowy projekt"
      description="Projekt grupuje repozytorium, zadania, workflow i wiedzę."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" loading={create.isPending} disabled={!name.trim()} onClick={() => create.mutate()}>
            Utwórz
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Nazwa">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder="np. Sklep internetowy" data-autofocus />}</Field>
        <Field label="Opis">{(p) => <Textarea {...p} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}
