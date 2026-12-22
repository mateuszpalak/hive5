import type { AgentRunSandbox } from '@hive/contracts';
import { Badge } from '@/ui';
import { sandboxBadgeMessages } from './sandbox-badge.messages';

const { t } = sandboxBadgeMessages;

export function NoSandboxBadge({ className, device }: { className?: string; device?: boolean }) {
  const hint = device ? t('sandbox.deviceHint') : t('sandbox.serverHint');
  return (
    <Badge tone="warning" className={className} title={hint}>
      {t('sandbox.none')}
      <span className="sr-only">: {hint}</span>
    </Badge>
  );
}

const SANDBOX_NAME: Record<Exclude<AgentRunSandbox, 'none'>, string> = { bwrap: 'bubblewrap', seatbelt: 'Seatbelt' };

export function SandboxBadge({ kind, className }: { kind: Exclude<AgentRunSandbox, 'none'>; className?: string }) {
  return (
    <Badge className={className} title={t('sandbox.onHint')}>
      {t('sandbox.on', { kind: SANDBOX_NAME[kind] })}
      <span className="sr-only">: {t('sandbox.onHint')}</span>
    </Badge>
  );
}
