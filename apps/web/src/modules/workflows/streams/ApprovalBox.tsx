import { useState } from 'react';
import type { WorkStreamDetail } from '@hive/contracts';
import { useProviderNames } from '@/shell';
import { Badge, Button, LimitMeter } from '@/ui';
import type { StreamActions } from './api';
import { LimitsFields } from './LimitsFields';
import { limitsDraft, parseLimits } from './logic';
import { streamsMessages } from './messages';

const { t } = streamsMessages;

function Accounts({ accounts }: { accounts: WorkStreamDetail['accounts'] }) {
  const names = useProviderNames();
  const providerName = (provider: string) => names[provider] ?? provider;
  return (
    <ul className="mt-2 max-w-md space-y-2">
      {accounts.map((a) => (
        <li key={a.provider}>
          {a.connected === false ? (
            <p className="flex items-start gap-2 text-small">
              <Badge tone="warning">{providerName(a.provider)}</Badge>
              <span className="text-muted">{t('accountMissing', { provider: providerName(a.provider) })}</span>
            </p>
          ) : (
            <LimitMeter label={t('account', { provider: providerName(a.provider) })} usedPercent={a.usedPercent} resetsAt={a.resetsAt} />
          )}
        </li>
      ))}
    </ul>
  );
}

export function ApprovalBox({ stream, plan, action, onReplan }: { stream: WorkStreamDetail; plan: NonNullable<WorkStreamDetail['plan']>; action: StreamActions; onReplan: () => void }) {
  const [draft, setDraft] = useState(() => limitsDraft(stream));
  const limits = parseLimits(draft);
  return (
    <section aria-label={t('approveTitle')} className="space-y-5 rounded-xl border border-line-strong bg-panel p-4 sm:p-5" data-testid="stream-approval">
      <div>
        <h2 className="text-base font-semibold">{t('approveTitle')}</h2>
        <p className="mt-1 max-w-prose text-small text-muted">
          {t('approveIntro', { count: stream.tasks.filter((x) => x.state === 'waiting').length })} {t('branchNote')}
        </p>
        {stream.approvedVersion !== null && <p className="mt-1 max-w-prose text-small text-muted">{t('changePending')}</p>}
      </div>
      <div>
        <h3 className="text-small font-medium">{t('payer')}</h3>
        <p className="mt-1 max-w-prose text-sm">{t('payerYou', { name: stream.payer.name })}</p>
        <Accounts accounts={stream.accounts} />
      </div>
      <LimitsFields draft={draft} onChange={setDraft} />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          size="lg"
          disabled={!limits}
          loading={action.isPending && action.variables.path === 'approve'}
          onClick={() => limits && action.mutate({ path: 'approve', body: { ...limits, version: plan.version, hash: plan.hash } })}
        >
          {t('approve')}
        </Button>
        <Button size="lg" onClick={onReplan}>
          {t('changePlan')}
        </Button>
        {stream.approvedVersion !== null && (
          <Button size="lg" variant="ghost" onClick={() => action.mutate({ path: 'keep-plan' })}>
            {t('keepApproved')}
          </Button>
        )}
      </div>
    </section>
  );
}
