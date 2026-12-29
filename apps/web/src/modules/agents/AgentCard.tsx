import { Badge, RowMenu, agentStatus, handleRowKey, useRowMenu, type MenuItem } from '@/ui';
import { AgentAvatar } from './components';
import type { AgentDetails } from './types';
import { agentsMessages } from './messages';

const { t } = agentsMessages;

function AgentCardState({ agent }: { agent: AgentDetails }) {
  if (agent.disabledAt) return <Badge>{t('card.off')}</Badge>;
  const line = agentStatus(agent)?.text;
  return line ? <span className="truncate text-small text-muted">{line}</span> : <Badge tone="idle">{t('card.ready')}</Badge>;
}

export function AgentCard({ agent, onOpen, menu, onMove, describedBy }: { agent: AgentDetails; onOpen?: () => void; menu?: MenuItem[]; onMove?: (delta: -1 | 1) => void; describedBy?: string }) {
  const rowMenu = useRowMenu(menu);
  const keys = { onMenu: rowMenu.open, moveAxes: 'both' as const, ...(onMove ? { onMove } : {}) };

  return (
    <article
      onContextMenu={rowMenu.onContextMenu}
      className="group relative flex h-full items-start gap-3 rounded-xl border border-line bg-bg p-3 text-left transition-colors hover:border-line-strong hover:bg-hover"
    >
      <AgentAvatar agent={agent} size="lg" />
      <div className="min-w-0 flex-1">
        <h3 className="truncate text-sm font-medium">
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
        <p className="mt-1.5 flex min-w-0">
          <AgentCardState agent={agent} />
        </p>
      </div>
      <div className="relative z-10 flex shrink-0 items-center">
        {menu && rowMenu.has && <RowMenu items={menu} buttonRef={rowMenu.ref} label={t('group.options', { name: agent.name })} variant="ghost" className="text-muted" />}
      </div>
    </article>
  );
}
