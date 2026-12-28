import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { Plus, Split } from 'lucide-react';
import { errorMessage, WORK_STREAM_LIMITS, type WorkStreamSummary } from '@hive/contracts';
import { useProjectScope, useSession } from '@/shell';
import { Badge, Button, Dialog, EmptyState, ErrorState, Field, Input, SectionToolbar, Select, Spinner, Textarea, toast } from '@/ui';
import { relativeTime } from '../meta';
import { useCreateStream, useStreamOptions, useStreams } from './api';
import { GroupCounts } from './GroupCounts';
import { streamStatus } from './logic';
import { streamsMessages } from './messages';

const { t } = streamsMessages;

function NewStreamDialog({ onClose }: { onClose: () => void }) {
  const { project, projects } = useSession();
  const active = projects.filter((x) => !x.archivedAt);
  const [projectId, setProjectId] = useState(active.find((x) => x.id === project?.id)?.id ?? '');
  const options = useStreamOptions(projectId || null);
  const create = useCreateStream();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [plannerAgentId, setPlanner] = useState('');
  const ready = !!projectId && !!title.trim() && !!goal.trim() && !!plannerAgentId;
  const submit = async () => {
    if (!ready || create.isPending) return;
    try {
      const { stream } = await create.mutateAsync({ projectId, title: title.trim(), goal: goal.trim(), plannerAgentId });
      void navigate({ to: '/workflows/streams/$streamId', params: { streamId: stream.id } });
    } catch (err) {
      toast.error(t('actionFailed'), { description: errorMessage(err) });
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('newStream')}
      size="form"
      persistent={!!goal.trim()}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" disabled={!ready} loading={create.isPending} onClick={() => void submit()}>
            {t('askForPlan')}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={t('projectField')}>
          {(p) => (
            <Select
              {...p}
              value={projectId}
              onChange={(e) => {
                setProjectId(e.target.value);
                setPlanner('');
              }}
            >
              <option value="">{t('pickProject')}</option>
              {active.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('titleField')}>{(p) => <Input {...p} value={title} maxLength={WORK_STREAM_LIMITS.title} onChange={(e) => setTitle(e.target.value)} data-autofocus />}</Field>
        <Field label={t('goalField')} help={t('goalHelp')}>
          {(p) => <Textarea {...p} rows={7} value={goal} maxLength={WORK_STREAM_LIMITS.goal} onChange={(e) => setGoal(e.target.value)} />}
        </Field>
        <Field label={t('plannerField')} help={t('planCost')}>
          {(p) => (
            <Select {...p} value={plannerAgentId} onChange={(e) => setPlanner(e.target.value)}>
              <option value="">{t('pickAgent')}</option>
              {options.data?.agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </form>
    </Dialog>
  );
}

function StreamRow({ stream }: { stream: WorkStreamSummary }) {
  const mine = useSession().user.id === stream.payer.id;
  const { tone, label } = streamStatus(stream, mine);
  return (
    <li className="border-b border-line">
      <Link
        to="/workflows/streams/$streamId"
        params={{ streamId: stream.id }}
        className="block min-h-11 space-y-1.5 rounded-sm px-2 py-3 hover:bg-selected focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="min-w-0 truncate text-sm font-medium">{stream.title}</span>
          <Badge tone={tone}>{label}</Badge>
          <span className="text-xs text-muted sm:ml-auto">
            {mine ? t('paysYou') : t('paysName', { name: stream.payer.name })} · {relativeTime(stream.createdAt)}
          </span>
        </span>
        <GroupCounts counts={stream.counts} mine={mine} />
      </Link>
    </li>
  );
}

export function StreamsTab() {
  const { query } = useProjectScope();
  const streams = useStreams(query);
  const [creating, setCreating] = useState(false);
  const button = (
    <Button variant="outline" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
      {t('newStream')}
    </Button>
  );
  return (
    <>
      {!!streams.data?.length && <SectionToolbar actions={button} />}
      <div className="mx-auto w-full max-w-6xl flex-1 px-4 pt-1 pb-6 sm:px-6">
        {streams.isPending ? (
          <div className="grid place-items-center py-16">
            <Spinner />
          </div>
        ) : !streams.data ? (
          <ErrorState title={t('listFailed')} error={streams.error} onRetry={() => void streams.refetch()} />
        ) : streams.data.length ? (
          <ul role="list" aria-label={t('tab')} className="border-t border-line">
            {streams.data.map((s) => (
              <StreamRow key={s.id} stream={s} />
            ))}
          </ul>
        ) : (
          <EmptyState icon={<Split />} title={t('emptyTitle')} description={t('emptyHint')} action={button} />
        )}
      </div>
      {creating && <NewStreamDialog onClose={() => setCreating(false)} />}
    </>
  );
}
