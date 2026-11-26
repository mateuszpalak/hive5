import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useMutation } from '@tanstack/react-query';
import { Hash, Lock } from 'lucide-react';
import type { Mention } from '@hive/contracts';
import { useSession } from '@/shell';
import { Button, cn, Dialog, Field, Input, Select, toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import { useMentionCandidates } from '../hooks';
import { MemberPicker } from './MemberPicker';
import { TtlField } from './TtlField';

export function normalizeName(input: string): string {
  return input
    .toLowerCase()
    .replace(/^#+/, '')
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 80);
}

export function CreateChannelDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { org, projects, project } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const candidates = useMentionCandidates();
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [kind, setKind] = useState<'public' | 'private'>('public');
  const [projectId, setProjectId] = useState<string>(project?.id ?? '');
  const [members, setMembers] = useState<Mention[]>([]);
  const [ttlDays, setTtlDays] = useState<number | null>(null);

  const reset = () => {
    setName('');
    setTopic('');
    setKind('public');
    setMembers([]);
    setTtlDays(null);
  };

  const create = useMutation({
    mutationFn: () => chatApi.createChannel({ name, kind, topic, projectId: projectId || null, members, ...(ttlDays !== null ? { ttlDays } : {}) }),
    onSuccess: (channel) => {
      void qc.invalidateQueries({ queryKey: chatKeys.channels(org.id) });
      toast.success(`Utworzono kanał #${channel.name}`);
      reset();
      onClose();
      void navigate({ to: '/chat/$channelId', params: { channelId: channel.id } });
    },
    onError: (err) => toast.error('Nie udało się utworzyć kanału', { description: (err as Error).message }),
  });

  const clean = normalizeName(name.trim());
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Nowy kanał"
      description="Kanały porządkują rozmowy wokół tematów, zespołów i projektów."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" loading={create.isPending} disabled={!clean} onClick={() => create.mutate()}>
            Utwórz kanał
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (clean) create.mutate();
        }}
      >
        <Field label="Nazwa" help={clean && clean !== name.trim() ? `Kanał będzie się nazywał #${clean}` : 'Małe litery, cyfry, „-” i „_”.'}>
          {(p) => (
            <div className="relative">
              <Hash className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
              <Input {...p} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="np. zespół-backend" className="pl-9" data-autofocus />
            </div>
          )}
        </Field>
        <Field label="Temat (opcjonalnie)">{(p) => <Input {...p} value={topic} maxLength={250} onChange={(e) => setTopic(e.target.value)} placeholder="O czym rozmawiamy?" />}</Field>
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Widoczność">
          {(
            [
              ['public', Hash, 'Publiczny', 'Każdy w organizacji może dołączyć'],
              ['private', Lock, 'Prywatny', 'Tylko zaproszone osoby'],
            ] as const
          ).map(([k, Icon, label, desc]) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              onClick={() => setKind(k)}
              className={cn('rounded-xl border p-3 text-left transition-colors', kind === k ? 'border-accent bg-accent-soft/50 dark:bg-accent/10' : 'border-border hover:bg-surface-2')}
            >
              <Icon className="mb-1 size-4 text-muted" />
              <div className="text-sm font-medium">{label}</div>
              <div className="text-xs text-muted">{desc}</div>
            </button>
          ))}
        </div>
        {projects.length > 0 && (
          <Field label="Projekt (opcjonalnie)">
            {(p) => (
              <Select {...p} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">— cała organizacja —</option>
                {projects.map((pr) => (
                  <option key={pr.id} value={pr.id}>
                    {pr.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <TtlField value={ttlDays} onChange={setTtlDays} />
        <div className="space-y-1.5">
          <div className="text-sm font-medium">Zaproś od razu (opcjonalnie)</div>
          <MemberPicker candidates={candidates} value={members} onChange={setMembers} />
        </div>
      </form>
    </Dialog>
  );
}
