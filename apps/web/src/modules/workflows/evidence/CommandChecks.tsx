import { SquareTerminal } from 'lucide-react';
import { errorMessage, type EvidenceCommandCheck, type EvidencePack } from '@hive/contracts';
import { Button, toast } from '@/ui';
import { formatDateTime } from '../meta';
import { useRunCommandChecks } from './api';
import { commandCheckMessages } from './command-checks.messages';

const { t } = commandCheckMessages;

function outcome(check: EvidenceCommandCheck): string {
  if (check.state === 'running') return t('running');
  if (check.reason) return t(`reason.${check.reason}`);
  return check.state === 'not_run' ? t('notRun') : t('exitCode', { code: check.exitCode ?? '?' });
}

function provenance({ version, commitSha, startedByName, finishedAt, attempt }: EvidenceCommandCheck): string {
  return [
    version === null ? null : t('onVersion', { version, commit: commitSha?.slice(0, 7) ?? '' }),
    startedByName && t('startedBy', { name: startedByName }),
    finishedAt && formatDateTime(finishedAt),
    attempt > 1 ? t('attempt', { count: attempt }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function CommandCheckResult({ check }: { check: EvidenceCommandCheck }) {
  return (
    <div className="flex items-start gap-2 text-sm" data-testid="evidence-command">
      <SquareTerminal aria-hidden className="mt-0.5 size-4 shrink-0 text-muted" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="break-words">
          {t('command', { name: check.name })}: {outcome(check)}
        </p>
        {check.command && <code className="block font-mono text-xs break-all text-muted">{check.command}</code>}
        {check.attempt > 0 && <p className="text-small text-muted">{provenance(check)}</p>}
        {check.outdated && <p className="text-small text-muted">{t('outdated')}</p>}
        {check.detail && <p className="text-small break-words text-muted">{check.detail}</p>}
        {check.output && (
          <pre tabIndex={0} aria-label={t('output', { name: check.name })} className="max-h-48 overflow-auto rounded-md bg-raised px-3 py-2 font-mono text-xs whitespace-pre-wrap break-words">
            {check.output}
          </pre>
        )}
      </div>
    </div>
  );
}

export function CommandChecksBar({ pack, readOnly }: { pack: EvidencePack; readOnly: boolean }) {
  const start = useRunCommandChecks(pack.runId);
  const { device, version } = pack;
  if (!device) return null;
  const { blocker, ownerName, running, canRun } = device;
  const text = running ? t('bar.running') : blocker ? t(`blocker.${blocker}`, { name: ownerName ?? '' }) : canRun ? t('bar.yours') : t('bar.owner', { name: ownerName ?? '' });
  const run = () => version && start.mutate(version.id, { onError: (err) => toast.error(t('startFailed'), { description: errorMessage(err) }) });
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5" data-testid="evidence-device">
      <p className="min-w-0 flex-1 basis-60 text-small text-muted" role="status">
        {text}
      </p>
      {canRun && version && !readOnly && (
        <Button size="sm" variant="outline" loading={start.isPending} onClick={run}>
          {t('run')}
        </Button>
      )}
    </div>
  );
}
