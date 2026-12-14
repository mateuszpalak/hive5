import { Fragment } from 'react';
import { isGuideAgent } from '@hive/contracts';
import { Badge, RowMenu, STATUS_LABEL, agentStatus, handleRowKey, useRowMenu, type MenuItem } from '@/ui';
import { AgentAvatar } from './components';
import { PERMISSIONS, relativeTime } from './format';
import type { AgentDetails } from './types';
import { agentsMessages } from './messages';

const { t } = agentsMessages;

export function agentStateLine(agent: AgentDetails): string {
  if (agent.disabledAt) return t('card.off');
  const line = agentStatus(agent);
  if (line?.text) return line.text;
  return STATUS_LABEL[agent.status];
}

export function agentCardMeta(agent: AgentDetails): string[] {
  const origin = isGuideAgent(agent) ? t('card.builtIn') : agent.source === 'marketplace' ? t('card.marketplace') : null;
  return [
    agent.model,
    PERMISSIONS[agent.permissions].label,
    agent.skills.length > 0 ? t('card.skills', { count: agent.skills.length }) : null,
    origin,
    agent.lastRunAt ? t('list.lastRun', { when: relativeTime(agent.lastRunAt) }) : t('list.neverRan'),
  ].filter((part): part is string => !!part);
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
  const meta = agentCardMeta(agent);

  return (
    <article
      onContextMenu={rowMenu.onContextMenu}
      className="group relative flex h-full flex-col gap-2.5 rounded-xl border border-line bg-panel p-3.5 text-left transition-colors hover:border-line-strong hover:bg-selected"
    >
      <div className="flex items-center gap-2.5">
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
        </div>
        <div className="relative z-10 flex shrink-0 items-center gap-1">
          {pending > 0 && (
            <Badge tone="waiting" aria-label={t('card.waiting', { count: pending })}>
              {pending}
            </Badge>
          )}
          {menu && rowMenu.has && <RowMenu items={menu} buttonRef={rowMenu.ref} label={t('group.options', { name: agent.name })} variant="ghost" className="-my-1 -mr-1.5 text-muted" />}
        </div>
      </div>
      <p className={waiting ? 'truncate text-small text-on-waiting' : 'truncate text-small text-muted'}>{agentStateLine(agent)}</p>
      {agent.traits.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {agent.traits.slice(0, 4).map((trait) => (
            <Badge key={trait} tone="tag">
              {trait}
            </Badge>
          ))}
        </div>
      )}
      <p className="mt-auto truncate border-t border-line pt-2 font-mono text-xs text-subtle">
        {meta.map((part, i) => (
          <Fragment key={part}>
            {i > 0 && <span aria-hidden> · </span>}
            <span>{part}</span>
          </Fragment>
        ))}
      </p>
    </article>
  );
}
