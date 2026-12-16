import { useId, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Hash, Lock } from 'lucide-react';
import type { Mention } from '@hive/contracts';
import { moduleMenuItems, useSession } from '@/shell';
import { Button, Choice, Dialog, Field, Input, Menu, Select, toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import { useMentionCandidates } from '../hooks';
import { MemberPicker } from './MemberPicker';
import { InvitedChips } from './InvitedChips';
import { TtlField } from './TtlField';
import { chatDialogMessages } from './messages';
import { errorMessage } from '@hive/contracts';

const { t: tr } = chatDialogMessages;

export function normalizeName(input: string): string {
  return input
    .toLowerCase()
    .replace(/^#+/, '')
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 80);
}

const START_LINK =
  'mr-auto min-w-0 truncate rounded-xs text-small text-muted underline-offset-2 hover:text-ink hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none';

function StartFrom({ onPick }: { onPick: (to: string) => void }) {
  const items = moduleMenuItems('channel.create');
  const [only] = items;
  if (!only) return <span className="mr-auto" />;
  if (items.length === 1)
    return (
      <button type="button" className={START_LINK} onClick={() => onPick(only.to)}>
        {only.label}
      </button>
    );
  return (
    <Menu
      align="start"
      items={items.map((it) => ({ label: it.label, ...(it.icon ? { icon: <it.icon /> } : {}), onSelect: () => onPick(it.to) }))}
      trigger={(p) => (
        <button type="button" {...p} className={START_LINK}>
          {tr('create.startFrom')}
        </button>
      )}
    />
  );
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
  const visibilityId = useId();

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
      toast.success(tr('create.created', { name: channel.name }));
      reset();
      onClose();
      void navigate({ to: '/chat/$channelId', params: { channelId: channel.id } });
    },
    onError: (err) => toast.error(tr('create.failed'), { description: errorMessage(err) }),
  });

  const clean = normalizeName(name.trim());
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tr('create.title')}
      description={tr('create.description')}
      size="form"
      footer={
        <>
          <StartFrom
            onPick={(to) => {
              onClose();
              void navigate({ to });
            }}
          />
          <Button variant="secondary" onClick={onClose}>
            {tr('cancel')}
          </Button>
          <Button variant="primary" loading={create.isPending} disabled={!clean} onClick={() => create.mutate()}>
            {tr('create.submit')}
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
        <Field label={tr('create.name')} help={clean ? tr('create.willBe', { name: clean }) : tr('create.nameHint')}>
          {(p) => (
            <div className="relative">
              <Hash className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
              <Input {...p} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={tr('create.namePlaceholder')} className="pl-9" data-autofocus />
            </div>
          )}
        </Field>
        <Field label={tr('create.topic')}>{(p) => <Input {...p} value={topic} maxLength={250} onChange={(e) => setTopic(e.target.value)} placeholder={tr('create.topicPlaceholder')} />}</Field>
        <div className="space-y-1.5">
          <span id={visibilityId} className="block text-small font-medium text-muted">
            {tr('create.visibility')}
          </span>
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-labelledby={visibilityId}>
            {(
              [
                ['public', Hash, tr('create.public'), tr('create.publicHint')],
                ['private', Lock, tr('create.private'), tr('create.privateHint')],
              ] as const
            ).map(([k, Icon, label, desc]) => (
              <Choice key={k} checked={kind === k} onChange={() => setKind(k)} className="gap-1 p-3">
                <span className="flex items-center gap-1.5 text-sm font-medium">
                  <Icon className="size-3.5 text-muted" aria-hidden />
                  {label}
                </span>
                <span className="text-small text-muted">{desc}</span>
              </Choice>
            ))}
          </div>
        </div>
        {projects.length > 0 && (
          <Field label={tr('create.project')}>
            {(p) => (
              <Select {...p} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">{tr('create.wholeOrg')}</option>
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
          <div className="text-small font-medium text-muted">{tr('create.invite')}</div>
          <InvitedChips candidates={candidates} value={members} onChange={setMembers} />
          <MemberPicker candidates={candidates} value={members} onChange={setMembers} resultsOnSearch />
        </div>
      </form>
    </Dialog>
  );
}
