import { useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { isRunActive, type AgentRunDetails, type RunStatus } from '@hive/contracts';
import { ModuleSlot, useSession } from '@/shell';
import { Markdown } from '@/ui';
import { DecidesAloneChip, useRunDecisions } from '../agent-decisions';
import { useRunnerDevices } from '../api';
import { AutonomyButton, useAutonomy } from '../autonomy';
import { RUN_TRIGGER_LABEL } from '../format';
import { networkWord, RunNetworkNote } from '../network';
import { describeRunLocation, deviceRunSandbox, RunSandboxNote, RunWhereFact, sandboxNotices, serverRunSandbox } from '../RunWhere';
import type { TranscriptItem } from '../transcript';
import type { AgentApproval } from '../types';
import { RunUsageSummary } from '../UsagePanel';
import { runMessages } from '../run.messages';
import { FactChip } from './FactChip';
import { Fold } from './Fold';
import { NoRepositoryNote } from './NoRepositoryNote';
import { pageMessages } from './page.messages';
import { Item } from './transcript-items';

const { t } = pageMessages;
const { t: tr } = runMessages;

export const DETAILS_ID = 'run-details';

interface RunDetailsProps {
  run: AgentRunDetails;
  status: RunStatus;
  restrictions: string[];
  noRepository: boolean | undefined;
  items: TranscriptItem[];
  pending: Map<string, AgentApproval>;
  open: boolean;
  onToggle: () => void;
  openRawLog: boolean;
}

const isUnattended = (run: AgentRunDetails) => run.context['runnerStart'] === 'unattended';

function useClosedLine({ run, restrictions, noRepository }: Pick<RunDetailsProps, 'run' | 'restrictions' | 'noRepository'>, canSeeAutonomy: boolean): string {
  const devices = useRunnerDevices();
  const autonomy = useAutonomy({ runId: run.id }, canSeeAutonomy).data;
  const decidesAlone = useRunDecisions(run.id).data?.decisionMode === 'decide_and_report';
  const where = describeRunLocation(run, devices.data ?? []);
  const network = networkWord(run.network, isUnattended(run));
  return [
    where.label,
    (serverRunSandbox(run) ?? deviceRunSandbox(run)) === 'none' && t('details.noSandbox'),
    network && t('details.network', { access: network }),
    autonomy && autonomy.effective.reason !== 'default' && t('details.autonomy', { level: autonomy.label }),
    decidesAlone && t('details.decidesAlone'),
    noRepository && t('details.noRepository'),
    restrictions.length > 0 && t('details.restricted'),
  ]
    .filter(Boolean)
    .join(' · ');
}

export function RunDetails(props: RunDetailsProps) {
  const { run, status, restrictions, noRepository, items, pending, open, onToggle, openRawLog } = props;
  const { user, hasRole } = useSession();
  const [rawLog, setRawLog] = useState(openRawLog);
  const [prompt, setPrompt] = useState(false);
  const canSeeAutonomy = run.actingUserId === user.id || hasRole('admin');
  const closedLine = useClosedLine(props, canSeeAutonomy);
  return (
    <div id={DETAILS_ID} className="border-t border-line pt-1.5">
      <Fold title={t('details')} summary={closedLine} open={open} onToggle={onToggle} testId="run-details">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {run.provenance && <FactChip label={tr('fact.startedBy')}>{RUN_TRIGGER_LABEL[run.provenance.kind]}</FactChip>}
          <RunWhereFact run={run} />
          {canSeeAutonomy && <AutonomyButton place={{ runId: run.id }} title={tr('page.autonomy')} fact={tr('fact.autonomy')} />}
          <DecidesAloneChip runId={run.id} />
        </div>
        <NoRepositoryNote show={noRepository} />
        {restrictions.length > 0 && (
          <p className="flex items-start gap-2 text-xs text-muted">
            <ShieldAlert className="mt-px size-3.5 shrink-0" aria-hidden />
            <span>{tr('page.restricted', { restrictions: restrictions.join('; ') })}</span>
          </p>
        )}
        <RunNetworkNote network={run.network} unattended={isUnattended(run)} />
        <RunSandboxNote run={run} notices={sandboxNotices(items.flatMap((i) => (i.kind === 'thinking' ? [i.text] : [])))} />
        <RunUsageSummary runId={run.id} />
        <ModuleSlot name="agents.run.environment" props={{ runId: run.id, active: isRunActive(status), place: 'details' }} />
        <Fold title={t('details.rawLog')} open={rawLog} onToggle={() => setRawLog(!rawLog)} testId="run-raw-log">
          {items.map((item) => (
            <Item key={item.key} item={item} pending={pending} />
          ))}
        </Fold>
        <Fold title={t('details.prompt')} open={prompt} onToggle={() => setPrompt(!prompt)} testId="run-prompt">
          <div className="rounded-lg bg-fill px-4 py-3">
            <Markdown>{run.prompt}</Markdown>
          </div>
        </Fold>
      </Fold>
    </div>
  );
}
