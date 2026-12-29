import type { ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Pencil, Power, PowerOff } from 'lucide-react';
import { isGuideAgent } from '@hive/contracts';
import { PageMenu, useOrgMembers, usePublishMenu, useSession } from '@/shell';
import { Badge, StatusText, agentStatus, type MenuItem } from '@/ui';
import { agentPublishPayload } from '../publish';
import { AgentAvatar, AgentStatusBadge } from '../components';
import { profileMessages } from '../profile.messages';
import type { AgentDetails } from '../types';

const { t: tr } = profileMessages;

function HeaderMenu({ agent, canManage, busy, onToggle }: { agent: AgentDetails; canManage: boolean; busy: boolean; onToggle: (on: boolean) => void }) {
  const navigate = useNavigate();
  const publish = usePublishMenu({
    kind: 'agent',
    slug: agent.slug,
    name: agent.name,
    build: () => agentPublishPayload(agent),
    ...(agent.source === 'marketplace' ? { disabledReason: tr('page.fromMarketplace') } : {}),
  });
  const off = !!agent.disabledAt;
  const items: MenuItem[] = [
    { label: tr('edit'), icon: <Pencil />, onSelect: () => void navigate({ to: '/agents/$agentId/edit', params: { agentId: agent.id } }) },
    ...(canManage && !isGuideAgent(agent) ? [{ label: off ? tr('page.enable') : tr('header.turnOff'), icon: off ? <Power /> : <PowerOff />, disabled: busy, onSelect: () => onToggle(off) }] : []),
    ...publish.items,
  ];
  return (
    <>
      <PageMenu label={tr('header.more')} items={items} />
      {publish.dialog}
    </>
  );
}

function OwnerLine({ agent }: { agent: AgentDetails }) {
  const { user } = useSession();
  const members = useOrgMembers();
  const ownerId = agent.ownerId ?? agent.authorId;
  const owner =
    ownerId === user.id
      ? tr('header.ownerYou')
      : (() => {
          const m = members.data?.members.find((x) => x.userId === ownerId);
          return m ? tr('header.owner', { name: m.user.name || m.user.email }) : '';
        })();
  const parts = [agent.role || agent.description || tr('agent'), owner].filter(Boolean);
  return <p className="truncate text-sm text-muted">{parts.join(' · ')}</p>;
}

export function AgentHeader({
  agent,
  canManage,
  waiting,
  activeRunId,
  busy,
  onToggle,
}: {
  agent: AgentDetails;
  canManage: boolean;
  waiting: boolean;
  activeRunId: string | null;
  busy: boolean;
  onToggle: (on: boolean) => void;
}) {
  const status = agentStatus(agent);
  let chip: ReactNode;
  if (agent.disabledAt) chip = <Badge tone="idle">{tr('disabled')}</Badge>;
  else if (waiting) chip = <Badge tone="waiting">{tr('header.waiting')}</Badge>;
  else if (agent.status !== 'idle') chip = <AgentStatusBadge status={agent.status} />;
  return (
    <div data-page-header className="w-full shrink-0">
      <div className="mx-auto flex w-full max-w-6xl items-center gap-4 px-4 pt-4 sm:px-6 sm:pt-6 xl:px-8">
        <div className="flex min-w-0 flex-1 items-center gap-4">
          <AgentAvatar agent={agent} size="xl" withStatus live runId={activeRunId} />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-xl font-semibold sm:text-2xl">{agent.name}</h1>
            <OwnerLine agent={agent} />
            {status && (
              <p className="flex text-sm text-ink">
                <StatusText status={status} until />
              </p>
            )}
          </div>
          {chip}
        </div>
        <HeaderMenu agent={agent} canManage={canManage} busy={busy} onToggle={onToggle} />
      </div>
    </div>
  );
}
