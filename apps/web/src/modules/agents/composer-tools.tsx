import { cloneElement, useEffect, type ReactElement } from 'react';
import { Link } from '@tanstack/react-router';
import { ListChecks } from 'lucide-react';
import { composerOptions, useComposerOptions, type ComposerToolsSlotProps } from '@/shell';
import { Button, cn } from '@/ui';
import { useAgent, useProviders } from './api';
import { AutonomyButton } from './autonomy';
import { ComposerWhere } from './composer-context';
import { composerMessages } from './composer.messages';
import { guardMessages } from './guard.messages';
import { providerPlanSupport, useChannelPlanFirst, usePlanFirstSupported } from './plan-first';

const { t } = composerMessages;

/**
 * Slot `chat.composer.tools` (D82, PLQ-627): the agent controls in the composer bar, like a chat app Build:
 * "Plan" for the next message on the left; where the agents work (repository, my device), the
 * autonomy level and the agent's model on the right. The same set in a channel, a DM with an agent
 * and a group DM with an agent; the agent page's start field shows the same parts.
 */
export function ComposerAgentTools(props: ComposerToolsSlotProps) {
  const { channelId, channelName, direct, agentId, archived } = props;
  return (
    <>
      <PlanChip {...props} />
      <span className="flex-1" aria-hidden />
      <ComposerWhere {...props} />
      {!archived && <AutonomyButton place={{ channelId }} title={direct ? t('autonomyDm') : guardMessages.t('autonomy.channel', { channel: channelName })} />}
      {agentId && <ModelLabel agentId={agentId} />}
    </>
  );
}

/**
 * "Plan" for the next message (D82): on, the agents it starts prepare a plan and wait for approval.
 * A channel or agent default "always plan first" shows it on and fixed (changed where it is set).
 */
export function PlanChip({ channelId, composerKey, direct, agentId, canWrite, archived }: ComposerToolsSlotProps) {
  const supported = usePlanFirstSupported();
  const channelDefault = useChannelPlanFirst(channelId, supported && !direct).data?.planFirst === true;
  const agent = useAgent(agentId ?? undefined).data?.agent;
  const providers = useProviders().data;
  const options = useComposerOptions(composerKey);
  // a DM agent whose provider cannot plan (Codex) gets no chip; in a channel the server decides per agent
  const providerCan = !agent || !providers || providerPlanSupport(providers, agent.provider).status === 'supported';
  const agentDefault = agent?.planFirst === true;
  const fixed = channelDefault || agentDefault;
  const usable = supported && canWrite && !archived && providerCan;
  const offered = usable && !fixed;

  useEffect(() => (offered ? composerOptions.offerPlan(composerKey) : undefined), [offered, composerKey]);

  if (!usable) return null;
  const on = fixed || options.planFirst;
  const title = channelDefault ? t('planChannelTitle') : agentDefault ? t('planAgentTitle', { name: agent?.name ?? '' }) : on ? t('planOnTitle') : t('planOffTitle');
  return (
    <BarToggle
      icon={<ListChecks />}
      label={t('plan')}
      on={on}
      fixed={fixed}
      title={title}
      keys={t('planShortcut')}
      testId="composer-plan"
      onToggle={() => composerOptions.set(composerKey, { planFirst: !options.planFirst })}
    />
  );
}

/**
 * D82, D84: a quiet rounded toggle chip of the composer bar ("Plan", "Wait for me"): honey tint when
 * on; `fixed` = on and set elsewhere (the tooltip says where), clicking does nothing.
 */
export function BarToggle({
  icon,
  label,
  on,
  fixed = false,
  title,
  keys,
  testId,
  onToggle,
}: {
  icon: ReactElement<{ className?: string }>;
  label: string;
  on: boolean;
  fixed?: boolean;
  title: string;
  /** the keyboard shortcut, shown with a mouse on wide screens */
  keys?: string;
  testId?: string;
  onToggle: () => void;
}) {
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-pressed={on}
      aria-disabled={fixed || undefined}
      title={title}
      data-testid={testId}
      onClick={() => {
        if (!fixed) onToggle();
      }}
      className={cn('shrink-0 rounded-full px-2.5 [&_svg]:size-4', on ? 'bg-accent-soft text-fg hover:bg-accent-soft' : 'text-muted', fixed && 'cursor-default', on && '[&_svg]:text-accent-hover')}
    >
      {cloneElement(icon, { 'aria-hidden': true } as never)}
      {label}
      {keys && !fixed && <kbd className="hidden rounded border border-border bg-surface-2 px-1 font-mono text-[10px] leading-4 text-muted pointer-fine:sm:inline">{keys}</kbd>}
    </Button>
  );
}

/** The model of a DM's agent, read only; it opens the agent, where its owner changes it. */
function ModelLabel({ agentId }: { agentId: string }) {
  const agent = useAgent(agentId).data?.agent;
  if (!agent?.model) return null;
  return (
    <Link
      to="/agents/$agentId"
      params={{ agentId }}
      title={t('model', { name: agent.name, model: agent.model })}
      className="hidden h-control-sm max-w-40 min-w-0 shrink items-center rounded-full sm:inline-flex px-2 text-xs text-muted hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:h-control-md"
    >
      <span className="truncate">{agent.model}</span>
    </Link>
  );
}
