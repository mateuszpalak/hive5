import type { ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Ellipsis, Pencil } from 'lucide-react';
import { isGuideAgent } from '@hive/contracts';
import { PublishButton, useModuleEnabled, useOrgMembers, useSession } from '@/shell';
import { Badge, Button, Popover, StatusText, Switch, agentStatus } from '@/ui';
import { agentPublishPayload } from '../publish';
import { AgentAvatar, AgentStatusBadge } from '../components';
import { profileMessages } from '../profile.messages';
import type { AgentDetails } from '../types';

const { t: tr } = profileMessages;

function OnSwitch({ agent, busy, onChange }: { agent: AgentDetails; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <label title={tr('page.disableTitle')} className="inline-flex h-control-md shrink-0 items-center gap-2 rounded-sm border border-line-strong px-2.5 text-small font-medium">
      <Switch size="sm" checked={!agent.disabledAt} disabled={busy} label={tr('header.onLabel')} onChange={onChange} />
      {tr('header.on')}
    </label>
  );
}

const PUBLISH_ROW = '[&_button]:w-full [&_button]:justify-start [&_button]:border-transparent [&_button>span]:inline';

function MoreActions({ agent }: { agent: AgentDetails }) {
  const blocked = agent.source === 'marketplace' ? tr('page.fromMarketplace') : undefined;
  return (
    <Popover
      label={tr('header.more')}
      align="end"
      trigger={(p) => (
        <Button {...p} variant="ghost" size="icon" aria-label={tr('header.more')} title={tr('header.more')}>
          <Ellipsis className="size-4" />
        </Button>
      )}
    >
      <div className={PUBLISH_ROW}>
        <PublishButton kind="agent" slug={agent.slug} name={agent.name} disabledReason={blocked} build={() => agentPublishPayload(agent)} />
        {blocked && <p className="px-2 pt-1 text-xs text-muted">{blocked}</p>}
      </div>
    </Popover>
  );
}

function Actions({ agent, canManage, busy, onToggle }: { agent: AgentDetails; canManage: boolean; busy: boolean; onToggle: (on: boolean) => void }) {
  const navigate = useNavigate();
  const publishable = useModuleEnabled('marketplace');
  return (
    <>
      {canManage && !isGuideAgent(agent) && <OnSwitch agent={agent} busy={busy} onChange={onToggle} />}
      <Button variant="primary" icon={<Pencil className="size-3.5" />} onClick={() => void navigate({ to: '/agents/$agentId/edit', params: { agentId: agent.id } })}>
        <span className="hidden sm:inline">{tr('edit')}</span>
        <span className="sr-only sm:hidden">{tr('edit')}</span>
      </Button>
      {publishable && (
        <div className="ml-auto md:ml-0">
          <MoreActions agent={agent} />
        </div>
      )}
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
  const actions = <Actions agent={agent} canManage={canManage} busy={busy} onToggle={onToggle} />;
  return (
    <div data-page-header className="w-full shrink-0">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-4 gap-y-3 px-4 pt-4 sm:px-6 sm:pt-6 xl:px-8">
        <div className="flex min-w-[min(16rem,100%)] flex-1 items-center gap-4">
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
        <div className="flex w-full flex-wrap items-center gap-2 md:ml-auto md:w-auto">{actions}</div>
      </div>
    </div>
  );
}
