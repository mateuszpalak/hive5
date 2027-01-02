import { useState, type ReactNode } from 'react';
import type { CriterionStatus, EvidenceCriterion, EvidenceEntry, EvidencePack, Id } from '@hive/contracts';
import { ModuleSlot, slotEntries } from '@/shell';
import { Badge, Button, Disclosure, ErrorState, Skeleton, type BadgeTone } from '@/ui';
import { formatDateTime } from '../meta';
import { AddProofDialog } from './AddProofDialog';
import { BrowserChecks } from './BrowserChecks';
import { CommandCheckResult, CommandChecksBar } from './CommandChecks';
import { useEvidencePack } from './api';
import { evidenceMessages } from './messages';
import { CiResult, ProofItem } from './ProofItem';

const { t } = evidenceMessages;

const HEADING = 'text-sm font-medium text-ink';
const STATUS_TONE: Record<CriterionStatus, BadgeTone> = { proven: 'success', passed: 'info', claimed: 'neutral', failed: 'danger', not_checked: 'warning' };

function versionLabel(entry: EvidenceEntry): string {
  if (entry.outdated) return entry.version === null ? t('outdated') : t('outdatedVersion', { version: entry.version });
  return entry.version === null ? t('noVersion') : t('onVersion', { version: entry.version });
}

function Entry({ entry }: { entry: EvidenceEntry }) {
  return (
    <li className="space-y-1.5 border-t border-line py-2.5 first:border-t-0" data-testid="evidence-entry">
      <p className="text-small text-muted">
        <span className="font-medium text-ink">{t(`entry.${entry.status}`)}</span> · {t(`source.${entry.source}`)}
        {entry.authorName && ` · ${entry.authorName}`} · {versionLabel(entry)} · {formatDateTime(entry.createdAt)}
      </p>
      {entry.note && <p className="text-sm break-words whitespace-pre-wrap">{entry.note}</p>}
      {entry.proofs.map((proof, i) => (
        <ProofItem key={i} proof={proof} />
      ))}
      {entry.source === 'agent' && entry.status === 'proven' && entry.proofs.length === 0 && <p className="text-small text-muted">{t('noProof')}</p>}
    </li>
  );
}

function Entries({ entries }: { entries: EvidenceEntry[] }) {
  return (
    <ul>
      {entries.toReversed().map((entry) => (
        <Entry key={entry.id} entry={entry} />
      ))}
    </ul>
  );
}

function CriterionRow({ criterion, onAdd }: { criterion: EvidenceCriterion; onAdd: (() => void) | null }) {
  const { entries, ciCheck, source, status } = criterion;
  return (
    <li className="space-y-1.5 border-t border-line py-3 first:border-t-0" data-testid="evidence-criterion" data-status={status}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
        <p className="min-w-0 flex-1 basis-60 text-sm break-words whitespace-pre-wrap">
          <span className="mr-1.5 font-mono text-xs text-muted">{criterion.id}</span>
          {criterion.text}
        </p>
        <Badge tone={STATUS_TONE[status]}>{t(`status.${status}`)}</Badge>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <p className="text-small text-muted">{source ? t(`source.${source}`) : criterion.outdated ? t('outdated') : null}</p>
        {onAdd && (
          <Button size="sm" variant="ghost" aria-label={t('addProofFor', { id: criterion.id })} onClick={onAdd}>
            {t('addProof')}
          </Button>
        )}
      </div>
      {ciCheck && <CiResult proof={ciCheck} />}
      {criterion.commandCheck && <CommandCheckResult check={criterion.commandCheck} />}
      {criterion.browserChecks.length > 0 && <BrowserChecks checks={criterion.browserChecks} />}
      {entries.length > 0 && (
        <Disclosure title={t('details', { count: entries.length })}>
          <Entries entries={entries} />
        </Disclosure>
      )}
    </li>
  );
}

export function summaryParts({ summary }: Pick<EvidencePack, 'summary'>): string[] {
  return [
    t('summary.total', { count: summary.total }),
    ...(summary.failed ? [t('summary.failed', { count: summary.failed })] : []),
    ...(summary.notChecked ? [t('summary.notChecked', { count: summary.notChecked })] : []),
    ...(summary.claimed ? [t('summary.claimed', { count: summary.claimed })] : []),
    ...(summary.passed ? [t('summary.passed', { count: summary.passed })] : []),
    t('summary.proven', { count: summary.proven }),
  ];
}

function notices(pack: EvidencePack): string[] {
  const { document: doc, version, ci } = pack;
  return [
    t(`document.${doc.state}`, { name: doc.name, date: doc.approvedAt ? formatDateTime(doc.approvedAt) : '' }),
    ...(doc.changedAfterApproval ? [t('changedAfterApproval')] : []),
    ...(doc.state !== 'missing' && pack.criteria.length === 0 ? [t('noCriteria', { name: doc.name })] : []),
    ...(pack.duplicateIds.length ? [t('duplicates', { ids: pack.duplicateIds.join(', ') })] : []),
    version ? t('resultVersion', { version: version.number, date: formatDateTime(version.createdAt) }) : t('noResultVersion'),
    ...(ci.state === 'no_target' || ci.state === 'not_connected' || ci.state === 'error' ? [t(`ci.${ci.state}`, { error: ci.error ?? '' })] : []),
  ];
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className={HEADING}>{title}</h3>
      {children}
    </section>
  );
}

function Leftovers({ pack }: { pack: EvidencePack }) {
  return (
    <>
      {pack.removed.length > 0 && (
        <Part title={t('removed')}>
          <ul className="space-y-1 text-sm text-muted">
            {pack.removed.map((c) => (
              <li key={c.id} className="break-words whitespace-pre-wrap">
                <span className="mr-1.5 font-mono text-xs">{c.id}</span>
                {c.text}
              </li>
            ))}
          </ul>
        </Part>
      )}
      {pack.unmatched.length > 0 && (
        <Part title={t('unmatched')}>
          {pack.unmatched.map((entry) => (
            <div key={entry.id} className="text-sm">
              <p className="break-words whitespace-pre-wrap">
                <span className="mr-1.5 font-mono text-xs text-muted">{entry.criterionId}</span>
                {entry.criterionText ?? t('unmatchedUnknown')}
              </p>
              <Entries entries={[entry]} />
            </div>
          ))}
        </Part>
      )}
    </>
  );
}

function Changes({ agentRunId, withDiff }: { agentRunId: Id | null; withDiff: boolean }) {
  const slot = withDiff ? 'workflow.run.diff' : 'workflow.run.changes';
  const shown = agentRunId && slotEntries(slot).length > 0;
  return (
    <Part title={t('changes')}>
      {!shown ? (
        <p className="text-sm text-muted">{t('noChanges')}</p>
      ) : withDiff ? (
        <ModuleSlot name="workflow.run.diff" props={{ agentRunIds: [agentRunId] }} />
      ) : (
        <ModuleSlot name="workflow.run.changes" props={{ agentRunId }} />
      )}
    </Part>
  );
}

function Risks({ risks }: Pick<EvidencePack, 'risks'>) {
  return (
    <Part title={t('risks')}>
      {risks.length === 0 ? (
        <p className="text-sm text-muted">{t('noRisks')}</p>
      ) : (
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {risks.map((risk, i) => (
            <li key={i} className="break-words">
              {risk.text} <span className="text-muted">({t('riskFrom', { step: risk.from })})</span>
            </li>
          ))}
        </ul>
      )}
    </Part>
  );
}

export function EvidencePackView({ runId, decided, readOnly = false, fallback = null }: { runId: Id; decided: boolean; readOnly?: boolean; fallback?: ReactNode }) {
  const query = useEvidencePack(runId);
  const [adding, setAdding] = useState<EvidenceCriterion | null>(null);
  if (query.isPending) return <Skeleton className="h-24" />;
  if (query.isError) return <ErrorState title={t('loadFailed')} error={query.error} onRetry={() => void query.refetch()} />;
  const pack = query.data;
  if (!pack) return fallback;
  return (
    <div className="space-y-4" data-testid="evidence-pack">
      <Part title={t('title')}>
        <p className="text-sm font-medium" data-testid="evidence-summary">
          {summaryParts(pack).join(' · ')}
        </p>
        <p className="text-small text-muted">{decided ? t('stateNow') : t('informs')}</p>
        {notices(pack).map((text) => (
          <p key={text} className="text-small text-muted">
            {text}
          </p>
        ))}
        <CommandChecksBar pack={pack} readOnly={readOnly} />
        <ul>
          {pack.criteria.map((c) => (
            <CriterionRow key={c.key} criterion={c} onAdd={pack.canAdd && !readOnly ? () => setAdding(c) : null} />
          ))}
        </ul>
      </Part>
      <Leftovers pack={pack} />
      <Changes agentRunId={pack.version?.agentRunId ?? null} withDiff={readOnly} />
      <Risks risks={pack.risks} />
      {adding && <AddProofDialog pack={pack} criterion={adding} onClose={() => setAdding(null)} />}
    </div>
  );
}
