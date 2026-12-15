import { cloneElement, useEffect, type ReactElement } from 'react';
import { Link } from '@tanstack/react-router';
import { ListChecks } from 'lucide-react';
import { composerOptions, useComposerOptions, type ComposerToolsSlotProps, type DashboardAskToolsSlotProps } from '@/shell';
import { Button, cn } from '@/ui';
import { useAgent, useProviders } from './api';
import { AutonomyButton } from './autonomy';
import { ComposerWhere } from './composer-context';
import { composerMessages } from './composer.messages';
import { guardMessages } from './guard.messages';
import { providerPlanSupport, useChannelPlanFirst, usePlanFirstSupported } from './plan-first';

const { t } = composerMessages;

export function ComposerAgentTools(props: ComposerToolsSlotProps) {
  const { channelId, channelName, direct, agentId, archived } = props;
  return (
    <>
      <PlanChip {...props} />
      {!archived && <AutonomyButton chip place={{ channelId }} title={direct ? t('autonomyDm') : guardMessages.t('autonomy.channel', { channel: channelName })} />}
      <ComposerWhere {...props} />
      <span className="flex-1" aria-hidden />
      {agentId && <ModelLabel agentId={agentId} />}
    </>
  );
}

export function AskAutonomyTool({ agentId, projectId }: DashboardAskToolsSlotProps) {
  return <AutonomyButton chip place={{ agentId, ...(projectId ? { projectId } : {}) }} title={t('autonomyAsk')} />;
}

export function PlanChip({ channelId, composerKey, direct, agentId, canWrite, archived }: ComposerToolsSlotProps) {
  const supported = usePlanFirstSupported();
  const channelDefault = useChannelPlanFirst(channelId, supported && !direct).data?.planFirst === true;
  const agent = useAgent(agentId ?? undefined).data?.agent;
  const providers = useProviders().data;
  const options = useComposerOptions(composerKey);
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
      className={cn(
        'shrink-0 rounded-[5px] border px-[7px] text-small font-normal [&_svg]:size-3.5',
        on ? 'border-honey/40 bg-honey-tint text-ink hover:bg-honey-tint' : 'border-line text-muted',
        fixed && 'cursor-default',
        on && '[&_svg]:text-on-waiting',
      )}
    >
      {cloneElement(icon, { 'aria-hidden': true } as never)}
      {label}
      {keys && !fixed && <kbd className="hidden rounded-xs border border-line-strong px-1 font-mono text-[10px] leading-4 text-muted pointer-fine:sm:inline">{keys}</kbd>}
    </Button>
  );
}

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
