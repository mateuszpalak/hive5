import { useMutation, useQueryClient } from '@tanstack/react-query';
import { agentResponseSchema, errorMessage, type DecideAgentAccessBody } from '@hive/contracts';
import { api, useSession } from '@/shell';
import { AgentStateCard, Badge, Button, toast } from '@/ui';
import { agentKeys } from './api';
import { PERMISSIONS } from './format';
import { pendingAccessMessages } from './pending-access.messages';
import type { AgentDetails } from './types';

export function PendingAccessCard({ agent }: { agent: AgentDetails }) {
  const { t } = pendingAccessMessages.useT();
  const { user, hasRole } = useSession();
  const qc = useQueryClient();
  const decide = useMutation({
    mutationFn: async (body: DecideAgentAccessBody) => (await api.post(`/api/agents/${agent.id}/pending-access`, body, agentResponseSchema)).agent,
    onSuccess: (_agent, { decision }) => toast.success(decision === 'accept' ? t('allowed') : t('kept')),
    onError: (err) => toast.error(t('failed'), { description: errorMessage(err) }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: agentKeys.list(agent.orgId) });
      void qc.invalidateQueries({ queryKey: agentKeys.detail(agent.id) });
    },
  });
  const pending = agent.pendingAccess;
  if (!pending) return null;
  const ownerId = agent.ownerId ?? agent.authorId;
  const canDecide = ownerId ? ownerId === user.id : hasRole('admin');
  const button = (decision: DecideAgentAccessBody['decision'], label: string) => (
    <Button
      size="sm"
      variant={decision === 'accept' ? 'primary' : 'secondary'}
      disabled={decide.isPending}
      loading={decide.isPending && decide.variables?.decision === decision}
      onClick={() => decide.mutate({ decision, pending })}
    >
      {label}
    </Button>
  );
  return (
    <AgentStateCard
      role="region"
      label={t('title', { version: pending.version })}
      chip={<Badge tone="waiting">{canDecide ? t('waitingForYou') : t('waitingForOwner')}</Badge>}
      title={t('title', { version: pending.version })}
      actions={
        canDecide && (
          <>
            {button('accept', t('allow'))}
            {button('dismiss', t('keep'))}
          </>
        )
      }
    >
      <p>{canDecide ? t('explain') : t('explainOther')}</p>
      <ul className="mt-2 list-disc space-y-0.5 pl-4 text-ink">
        {pending.permissions && <li>{t('permissions', { from: PERMISSIONS[agent.permissions].label, to: PERMISSIONS[pending.permissions].label })}</li>}
        {pending.skills.length > 0 && <li>{t('skills', { list: pending.skills.join(', ') })}</li>}
        {pending.apps.length > 0 && <li>{t('apps', { list: pending.apps.join(', ') })}</li>}
      </ul>
    </AgentStateCard>
  );
}
