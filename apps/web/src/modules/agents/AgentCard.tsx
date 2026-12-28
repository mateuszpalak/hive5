import { Badge, RowMenu, agentStatus, handleRowKey, useRowMenu, type MenuItem } from '@/ui';
import { AgentAvatar } from './components';
import type { AgentDetails } from './types';
import { agentsMessages } from './messages';

const { t } = agentsMessages;

export function AgentCard({ agent, onOpen, menu, onMove, describedBy }: { agent: AgentDetails; onOpen?: () => void; menu?: MenuItem[]; onMove?: (delta: -1 | 1) => void; describedBy?: string }) {
  const rowMenu = useRowMenu(menu);
  const keys = { onMenu: rowMenu.open, moveAxes: 'both' as const, ...(onMove ? { onMove } : {}) };
  const line = agent.disabledAt ? null : agentStatus(agent)?.text;

  return (
    <article onContextMenu={rowMenu.onContextMenu} className="group relative flex h-full items-center gap-2.5 rounded-lg p-2 text-left transition-colors hover:bg-hover">
      <AgentAvatar agent={agent} size="md" />
      <div className="min-w-0 flex-1 leading-tight">
        <h3 className="truncate text-sm font-medium">
          <button
            type="button"
            onClick={onOpen}
            onKeyDown={(e) => handleRowKey(e, keys)}
            aria-describedby={describedBy}
            className="max-w-full truncate text-left outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-honey/40"
          >
            {agent.name}
          </button>
        </h3>
        <p className="truncate text-small text-muted">{line || agent.role || agent.description || t('list.noRole')}</p>
      </div>
      <div className="relative z-10 flex shrink-0 items-center gap-1">
        {agent.disabledAt && <Badge>{t('card.off')}</Badge>}
        {menu && rowMenu.has && <RowMenu items={menu} buttonRef={rowMenu.ref} label={t('group.options', { name: agent.name })} variant="ghost" className="text-muted" />}
      </div>
    </article>
  );
}
