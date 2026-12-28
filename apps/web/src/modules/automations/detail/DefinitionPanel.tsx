import type { ReactNode } from 'react';
import { useSession } from '@/shell';
import { Button, toast } from '@/ui';
import { useAutomationPoll, useOptions, usePollAutomationNow } from '../api';
import { conditionText } from '../AutomationInspector';
import { NextRun } from '../components';
import { ACTION_LABEL, CATCH_UP_OPTIONS, TRIGGER_LABEL, describeAction, describePoller, describeTrigger, filterToRows } from '../logic';
import type { AutomationDef } from '../types';
import { automationsMessages } from '../messages';
import { automationPageMessages } from '../page.messages';
import { TriggerProblems } from '../TriggerProblems';
import { errorMessage } from '@hive/contracts';

const { t: tr } = automationsMessages;
const { t } = automationPageMessages;

export function useNameLookup() {
  const options = useOptions();
  const { projects } = useSession();
  return {
    agent: (id: string) => options.data?.agents?.find((x) => x.id === id)?.name,
    workflow: (id: string) => options.data?.workflows?.find((x) => x.id === id)?.name,
    channel: (id: string) => options.data?.channels?.find((x) => x.id === id)?.name,
    project: (id: string) => projects.find((p) => p.id === id)?.name,
  };
}

function Item({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 border-b border-line pb-3">
      <dt className="text-small text-muted">{label}</dt>
      <dd className="min-w-0 text-sm leading-snug break-words">{children}</dd>
    </div>
  );
}

function catchUpLabel(a: AutomationDef): string {
  const policy = a.trigger.kind === 'schedule' ? (a.trigger.catchUp ?? 'once') : 'once';
  return (CATCH_UP_OPTIONS.find((o) => o.value === policy)?.label ?? '').toLowerCase();
}

function PollStatus({ automation, canPoll }: { automation: AutomationDef; canPoll: boolean }) {
  const poll = useAutomationPoll(automation.id);
  const pollNow = usePollAutomationNow();
  const state = poll.data;
  if (!state) return null;
  return (
    <div className="mt-1 space-y-1.5">
      <p className={state.lastError ? 'text-small text-danger' : 'text-small text-muted'}>{describePoller(state)}</p>
      {canPoll && automation.enabled && (
        <Button
          size="sm"
          variant="secondary"
          loading={pollNow.isPending}
          onClick={() =>
            pollNow.mutate(automation.id, {
              onSuccess: (r) => (r.error ? toast.error(tr('pollingFailed'), { description: r.error }) : toast.success(r.fired ? tr('firedCount', { fired: r.fired }) : tr('noNewItems'))),
              onError: (err) => toast.error(tr('pollingFailed'), { description: errorMessage(err) }),
            })
          }
        >
          {tr('checkNow')}
        </Button>
      )}
    </div>
  );
}

function TriggerItem({ automation: a, canPoll }: { automation: AutomationDef; canPoll: boolean }) {
  const options = useOptions();
  const condition = conditionText(a);
  const customFilter = a.trigger.kind !== 'schedule' && a.trigger.filter && filterToRows(a.trigger.filter) === null ? a.trigger.filter : null;
  return (
    <Item label={tr('trigger')}>
      <span className="block">{describeTrigger(a.trigger, options.data)}</span>
      <span className="block text-small text-muted">{TRIGGER_LABEL[a.trigger.kind]}</span>
      {condition && <span className="mt-0.5 block font-mono text-xs text-muted">{condition}</span>}
      {customFilter && <code className="mt-1.5 block rounded-md border border-line bg-bg p-1.5 font-mono text-[11px] break-all text-muted">{JSON.stringify(customFilter)}</code>}
      {a.enabled && a.trigger.kind === 'schedule' && (
        <span className="mt-1 block">
          <NextRun iso={a.nextRunAt} />
        </span>
      )}
      {a.trigger.kind === 'schedule' && <span className="mt-1 block text-small text-muted">{tr('afterServerDowntime', { catchUpLabel: catchUpLabel(a) })}</span>}
      {(a.trigger.kind === 'webhook' || a.trigger.kind === 'poll') && (
        <div className="mt-1.5 empty:hidden">
          <TriggerProblems source={a.trigger.source} event={a.trigger.event} polling={a.trigger.kind === 'poll'} />
        </div>
      )}
      {a.trigger.kind === 'poll' && <PollStatus automation={a} canPoll={canPoll} />}
    </Item>
  );
}

export function AuthorityNote({ kind }: { kind: AutomationDef['trigger']['kind'] }) {
  if (kind === 'schedule') return null;
  return <p className="text-small text-muted">{t(`authority.${kind}`)}</p>;
}

export function DefinitionPanel({ automation: a, canPoll }: { automation: AutomationDef; canPoll: boolean }) {
  const options = useOptions();
  const lookup = useNameLookup();
  const owner = options.data?.members.find((m) => m.id === a.ownerId);
  return (
    <div className="flex flex-col gap-3.5">
      <h2 className="text-xs font-medium text-subtle">{tr('definition')}</h2>
      {a.description && <p className="text-sm text-muted">{a.description}</p>}
      <dl className="flex flex-col gap-3">
        <TriggerItem automation={a} canPoll={canPoll} />
        <Item label={tr('actions')}>
          <ol className="space-y-1.5">
            {a.actions.map((action, i) => (
              <li key={i} className="flex gap-2">
                <span className="grid size-5 shrink-0 place-items-center rounded-xs bg-raised font-mono text-[11px] font-semibold text-muted">{i + 1}</span>
                <span className="min-w-0">
                  <span className="block text-small text-muted">{ACTION_LABEL[action.kind]}</span>
                  <span className="block">{describeAction(action, lookup)}</span>
                </span>
              </li>
            ))}
          </ol>
        </Item>
        <Item label={tr('onBehalfOf')}>{owner ? t('payer', { name: owner.name }) : '–'}</Item>
        {a.projectId && <Item label={tr('project')}>{lookup.project(a.projectId) ?? '–'}</Item>}
        {a.dedupeKey && (
          <Item label={tr('deduplicationKey')}>
            <span className="font-mono text-xs">{a.dedupeKey}</span>
          </Item>
        )}
      </dl>
      <AuthorityNote kind={a.trigger.kind} />
    </div>
  );
}
