import { lazy, Suspense } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { AlertCircle, Bot, MessageSquare } from 'lucide-react';
import { useSession, useStartDm, type AgentProfileSlotProps } from '@/shell';
import { Badge, Button, Spinner, StatusText, agentStatus } from '@/ui';
import { useAgent } from './api';
import { AgentAvatar, AgentStatusBadge } from './components';
import { agentsMessages } from './messages';
import { optionalErrorMessage } from '@hive/contracts';

const { t } = agentsMessages;

const AgentProfileBlock = lazy(() => import('./AgentPage').then((m) => ({ default: m.AgentProfileBlock })));

function Loading() {
  return (
    <div className="grid h-32 place-items-center" role="status" aria-label={t('profile.loading')}>
      <Spinner className="size-5" />
    </div>
  );
}

export function AgentProfileSlot({ agentId, titleId, canMessage = true }: AgentProfileSlotProps) {
  const q = useAgent(agentId);
  const { user, hasRole } = useSession();
  const navigate = useNavigate();
  const dm = useStartDm();
  const agent = q.data?.agent;
  if (!agent) {
    if (q.isLoading) return <Loading />;
    return (
      <p className="flex items-start gap-2 text-sm text-muted" role="alert">
        <AlertCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
        {optionalErrorMessage(q.error) ?? t('profile.loadFailed')}
      </p>
    );
  }
  const canManage = (agent.ownerId ?? agent.authorId) === user.id || hasRole('admin');
  const status = agentStatus(agent);
  return (
    <div className="space-y-8">
      <section aria-labelledby={titleId} className="space-y-3">
        <div className="flex items-start gap-3">
          <AgentAvatar agent={agent} size="xl" live />
          <div className="min-w-0 flex-1 pt-0.5">
            <h3 id={titleId} className="font-display text-lg leading-tight font-bold break-words">
              {agent.name}
            </h3>
            {agent.role && <p className="mt-0.5 text-sm text-muted">{agent.role}</p>}
            <div className="mt-1.5">{agent.disabledAt ? <Badge tone="danger">{t('disabled')}</Badge> : <AgentStatusBadge status={agent.status} />}</div>
          </div>
        </div>
        {status && (
          <p className="flex rounded-xl bg-fill px-4 py-2.5 text-sm text-fg">
            <StatusText status={status} until />
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {canMessage && (
            <Button
              className="flex-auto whitespace-nowrap"
              size="sm"
              variant="primary"
              icon={<MessageSquare className="size-3.5" />}
              loading={dm.isPending}
              onClick={() => dm.mutate({ kind: 'agent', id: agent.id })}
            >
              {t('profile.message')}
            </Button>
          )}
          <Button
            className="flex-auto whitespace-nowrap"
            size="sm"
            variant={canMessage ? 'outline' : 'primary'}
            icon={<Bot className="size-3.5" />}
            onClick={() => void navigate({ to: '/agents/$agentId', params: { agentId: agent.id } })}
          >
            {t('profile.open')}
          </Button>
        </div>
      </section>
      <Suspense fallback={<Loading />}>
        <AgentProfileBlock agent={agent} canManage={canManage} />
      </Suspense>
    </div>
  );
}
