import { useNavigate } from '@tanstack/react-router';
import { SidebarHeading, SidebarItem, useAgentList, useSession } from '@/shell';
import { Avatar } from '@/ui';
import { useDashboardData } from './dashboard-query';
import { homeMessages } from './home.messages';

export function LiveSidebarBlock() {
  const { t } = homeMessages.useT();
  const { project } = useSession();
  const navigate = useNavigate();
  const agents = useAgentList().data;
  const items = useDashboardData(project?.id ?? null).data?.counters.agents?.items ?? [];
  return (
    <div>
      <SidebarHeading>{t('live.title')}</SidebarHeading>
      {items.length === 0 ? (
        <p className="px-2 py-1 text-sm text-muted">{t('live.nothing')}</p>
      ) : (
        items.map((a) => {
          const busy = a.status === 'working';
          const agent = agents?.find((x) => x.id === a.id);
          return (
            <SidebarItem
              key={a.id}
              icon={<Avatar kind="agent" name={a.name} src={agent?.avatar ?? null} slug={agent?.slug ?? null} size="xs" mood={busy ? 'working' : 'waiting'} />}
              label={a.name}
              trailing={<span className={busy ? 'text-small text-muted' : 'text-small text-on-waiting'}>{busy ? t('live.working') : t('live.waiting')}</span>}
              onClick={() => void navigate(a.runId ? { to: '/agents/runs/$runId', params: { runId: a.runId } } : { to: '/agents/$agentId', params: { agentId: a.id } })}
            />
          );
        })
      )}
    </div>
  );
}
