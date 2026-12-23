import { Badge, RowMenu, STATUS_LABEL, agentStatus, handleRowKey, useRowMenu, type MenuItem } from '@/ui';
import { AgentAvatar } from './components';
import type { AgentDetails } from './types';
import { agentsMessages } from './messages';

const { t } = agentsMessages;

export function agentStateLine(agent: AgentDetails, pending = 0): string | null {
  if (agent.status === 'blocked' || pending > 0) return STATUS_LABEL.blocked;
  if (agent.disabledAt) return t('card.off');
  return agentStatus(agent)?.text ?? (agent.status === 'working' ? STATUS_LABEL.working : null);
}

export function AgentCard({
  agent,
  pending = 0,
  onOpen,
  menu,
  onMove,
  describedBy,
}: {
  agent: AgentDetails;
  pending?: number;
  onOpen?: () => void;
  menu?: MenuItem[];
  onMove?: (delta: -1 | 1) => void;
  describedBy?: string;
}) {
  const rowMenu = useRowMenu(menu);
  const keys = { onMenu: rowMenu.open, moveAxes: 'both' as const, ...(onMove ? { onMove } : {}) };
  const waiting = agent.status === 'blocked' || pending > 0;
  const state = agentStateLine(agent, pending);

  return (
    <article
      onContextMenu={rowMenu.onContextMenu}
      className="group relative flex h-full items-center gap-2.5 rounded-xl border border-line bg-panel p-3 text-left transition-colors hover:border-line-strong hover:bg-selected"
    >
      <AgentAvatar agent={agent} size="lg" withStatus />
      <div className="min-w-0 flex-1 leading-tight">
        <h3 className="truncate font-semibold">
          <button
            type="button"
            onClick={onOpen}
            onKeyDown={(e) => handleRowKey(e, keys)}
            aria-describedby={describedBy}
            className="max-w-full truncate text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-honey/40"
          >
            {agent.name}
          </button>
        </h3>
        <p className="truncate text-small text-muted">{agent.role || agent.description || t('list.noRole')}</p>
        {state && <p className={waiting ? 'truncate text-small text-on-waiting' : 'truncate text-small text-ink'}>{state}</p>}
      </div>
      <div className="relative z-10 flex shrink-0 items-center gap-1">
        {pending > 0 && (
          <Badge tone="waiting" aria-label={t('card.waiting', { count: pending })}>
            {pending}
          </Badge>
        )}
        {menu && rowMenu.has && <RowMenu items={menu} buttonRef={rowMenu.ref} label={t('group.options', { name: agent.name })} variant="ghost" className="-my-1 -mr-1.5 text-muted" />}
      </div>
    </article>
  );
}
