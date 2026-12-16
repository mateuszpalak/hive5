import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Hash, ListChecks, Package } from 'lucide-react';
import { actionProposalRef, actionProposalResponseSchema, type ActionProposal, type Id, type ProposedAction, errorMessage } from '@hive/contracts';
import { api, defineMessages, useSession, type ChatMessageSlotProps } from '@/shell';
import { Badge, Button, toast } from '@/ui';
import { ORG_SETUP_KEY } from './GuideSetupCard';

export const proposalMessages = defineMessages(
  'agents.actionProposal',
  {
    label: 'Proposed step',
    install: 'Install the {kind} “{name}”',
    task: 'Create the task “{title}”',
    taskIn: 'Create the task “{title}” in {project}',
    channel: 'Create the channel #{name}',
    'kind.agent': 'agent',
    'kind.skill': 'skill',
    'kind.guideline': 'rule',
    'kind.workflow': 'workflow',
    'kind.automation': 'automation',
    doIt: 'Do it',
    dismiss: 'Dismiss',
    waiting: 'Waiting for you',
    otherPerson: 'Only the person the agent works for can run this step.',
    done: 'Done',
    failed: 'Could not do it',
    dismissed: 'Dismissed',
    expired: 'Expired',
    open: 'Open',
    actionFailed: 'The step did not run',
  },
  {
    label: 'Proponowany krok',
    install: 'Zainstaluj: {kind} „{name}”',
    task: 'Utwórz zadanie „{title}”',
    taskIn: 'Utwórz zadanie „{title}” w {project}',
    channel: 'Utwórz kanał #{name}',
    'kind.agent': 'agent',
    'kind.skill': 'skill',
    'kind.guideline': 'zasada',
    'kind.workflow': 'workflow',
    'kind.automation': 'automatyzacja',
    doIt: 'Wykonaj',
    dismiss: 'Odrzuć',
    waiting: 'Czeka na Ciebie',
    otherPerson: 'Ten krok może wykonać tylko osoba, dla której pracuje agent.',
    done: 'Zrobione',
    failed: 'Nie udało się',
    dismissed: 'Odrzucone',
    expired: 'Wygasło',
    open: 'Otwórz',
    actionFailed: 'Krok się nie wykonał',
  },
);

const { t } = proposalMessages;

const ICONS = { install_item: Package, create_task: ListChecks, create_channel: Hash } as const;

export function proposalTitle(action: ProposedAction, subject: string | null): string {
  if (action.kind === 'install_item') return t('install', { kind: t(`kind.${action.itemKind}`), name: subject ?? action.slug });
  if (action.kind === 'create_task') return subject ? t('taskIn', { title: action.title, project: subject }) : t('task', { title: action.title });
  return t('channel', { name: action.name });
}

export function ChatActionProposal({ author, metadata }: ChatMessageSlotProps) {
  const id = author.kind === 'agent' ? actionProposalRef(metadata) : null;
  return id ? <ActionProposalCard id={id} /> : null;
}

function useProposal(id: Id) {
  const { org } = useSession();
  return useQuery({
    queryKey: ['agents', org.id, 'action-proposal', id],
    queryFn: async () => (await api.get(`/api/agents/action-proposals/${id}`, actionProposalResponseSchema)).proposal,
  });
}

function ActionProposalCard({ id }: { id: Id }) {
  const { org, user } = useSession();
  const qc = useQueryClient();
  const q = useProposal(id);
  const decide = useMutation({
    mutationFn: async (verb: 'accept' | 'dismiss') => (await api.post(`/api/agents/action-proposals/${id}/${verb}`, {}, actionProposalResponseSchema)).proposal,
    onSuccess: (p) => {
      qc.setQueryData(['agents', org.id, 'action-proposal', id], p);
      void qc.invalidateQueries({ queryKey: ORG_SETUP_KEY });
      if (p.status === 'failed') toast.error(t('actionFailed'), { description: p.result?.error ?? undefined });
    },
    onError: (err) => toast.error(t('actionFailed'), { description: errorMessage(err) }),
  });
  if (!q.data) return null;
  const p = q.data;
  const Icon = ICONS[p.action.kind];
  const mine = p.addressedTo === user.id;

  return (
    <section aria-label={t('label')} className="card-quiet mt-1.5 max-w-2xl p-3">
      <div className="flex items-start gap-3">
        <span className="card-quiet-icon" aria-hidden>
          <Icon />
        </span>
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <p className="font-medium text-balance text-fg">{proposalTitle(p.action, p.subjectName)}</p>
            {p.reason && <p className="text-sm text-pretty text-muted">{p.reason}</p>}
          </div>
          <ProposalState proposal={p} mine={mine} busy={decide.isPending} onDecide={(verb) => decide.mutate(verb)} />
        </div>
      </div>
    </section>
  );
}

function ProposalState({ proposal: p, mine, busy, onDecide }: { proposal: ActionProposal; mine: boolean; busy: boolean; onDecide: (verb: 'accept' | 'dismiss') => void }) {
  if (p.status === 'pending') {
    if (!mine) return <p className="text-xs text-muted">{t('otherPerson')}</p>;
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="waiting">{t('waiting')}</Badge>
        <Button size="sm" variant="primary" loading={busy} onClick={() => onDecide('accept')}>
          {t('doIt')}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => onDecide('dismiss')}>
          {t('dismiss')}
        </Button>
      </div>
    );
  }
  if (p.status === 'done') {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="success">{t('done')}</Badge>
        {p.result?.link && (
          <Link to={p.result.link} className="text-sm font-medium text-accent-hover underline-offset-2 hover:underline">
            {t('open')}
          </Link>
        )}
      </div>
    );
  }
  if (p.status === 'failed') {
    return (
      <div className="space-y-1">
        <Badge tone="warning">{t('failed')}</Badge>
        {p.result?.error && <p className="text-sm text-pretty text-muted">{p.result.error}</p>}
      </div>
    );
  }
  return <Badge tone="neutral">{t(p.status)}</Badge>;
}
