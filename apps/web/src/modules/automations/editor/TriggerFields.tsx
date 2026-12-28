import { Link } from '@tanstack/react-router';
import { CalendarClock } from 'lucide-react';
import { formatDateParts, useDebounced } from '@/shell';
import { Choice, Field, Input, Select } from '@/ui';
import { useSchedulePreview } from '../api';
import { OptionTiles, TriggerIcon } from '../components';
import { CATCH_UP_OPTIONS, TRIGGER_LABEL, describeIntervalSeconds, draftTrigger, type Draft } from '../logic';
import type { AutomationOptions, SchedulePreset, TriggerKind } from '../types';
import { automationsMessages } from '../messages';
import { eventHelp } from '../trigger-events';
import { TriggerProblems } from '../TriggerProblems';
import { SectionHeading } from './parts';

const { t: tr } = automationsMessages;

export function TriggerSection({ draft, update, options, errors }: { draft: Draft; update: (p: Partial<Draft>) => void; options: AutomationOptions | undefined; errors: Record<string, string> }) {
  const kinds: TriggerKind[] = ['schedule', 'webhook', 'poll', 'event'];
  return (
    <section className="flex flex-col gap-3.5" aria-labelledby="automation-trigger">
      <SectionHeading divided title={<span id="automation-trigger">{tr('trigger')}</span>} description={tr('whenTheAutomationShouldRun')} />
      <div role="radiogroup" aria-labelledby="automation-trigger" className="grid grid-cols-2 gap-2">
        {kinds.map((k) => (
          <Choice key={k} checked={draft.triggerKind === k} onChange={() => update({ triggerKind: k })} className="flex-row items-center gap-2 px-3 py-2.5">
            <TriggerIcon kind={k} className="text-muted" />
            <span className="min-w-0 text-sm font-medium">{TRIGGER_LABEL[k]}</span>
          </Choice>
        ))}
      </div>
      {draft.triggerKind === 'schedule' && <ScheduleEditor draft={draft} update={update} error={errors['schedule']} />}
      {draft.triggerKind === 'webhook' && <WebhookEditor draft={draft} update={update} options={options} error={errors['trigger']} />}
      {draft.triggerKind === 'poll' && (
        <div className="space-y-3">
          <WebhookEditor draft={draft} update={update} options={options} error={errors['trigger']} polling />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label={tr('pollEveryMinutes')}
              error={errors['poll']}
              help={tr('hive5ChecksTheIntegrationItself', { describeIntervalSeconds: describeIntervalSeconds(Math.round((draft.poll.intervalMinutes || 0) * 60)) })}
            >
              {(p) => <Input {...p} type="number" min={1} max={10080} value={draft.poll.intervalMinutes} onChange={(e) => update({ poll: { intervalMinutes: Number(e.target.value) } })} />}
            </Field>
          </div>
          <p className="text-xs text-muted">{tr('theFirstPollRemembersThe')}</p>
        </div>
      )}
      {draft.triggerKind === 'event' && (
        <Field label={tr('event')} error={errors['trigger']} help={options?.events.find((e) => e.event === draft.event.event)?.description}>
          {(p) => (
            <Select {...p} value={draft.event.event} onChange={(e) => update({ event: { event: e.target.value } })}>
              {(options?.events ?? []).map((e) => (
                <option key={e.event} value={e.event}>
                  {e.label}
                </option>
              ))}
              {options && !options.events.some((e) => e.event === draft.event.event) && <option value={draft.event.event}>{draft.event.event}</option>}
            </Select>
          )}
        </Field>
      )}
    </section>
  );
}

function ScheduleEditor({ draft, update, error }: { draft: Draft; update: (p: Partial<Draft>) => void; error: string | undefined }) {
  const s = draft.schedule;
  const set = (patch: Partial<Draft['schedule']>) => update({ schedule: { ...s, ...patch } });
  const trigger = draftTrigger(draft);
  const presetInput = useDebounced(trigger, 400, JSON.stringify(trigger));
  const preview = useSchedulePreview(
    presetInput.kind === 'schedule' && presetInput.preset
      ? { preset: presetInput.preset as SchedulePreset, ...(presetInput.preset.type === 'cron' ? { cron: presetInput.cron } : {}), timezone: presetInput.timezone ?? 'Europe/Warsaw' }
      : null,
  );
  const presets: { id: Draft['schedule']['preset']; label: string }[] = [
    { id: 'weekdays', label: tr('weekdays') },
    { id: 'daily', label: tr('daily') },
    { id: 'interval', label: tr('everyXMinutes') },
    { id: 'cron', label: 'Cron' },
  ];
  return (
    <div className="space-y-3">
      <OptionTiles label={tr('scheduleType')} className="grid-cols-2" options={presets} value={s.preset} onChange={(preset) => set({ preset })} />
      <div className="grid gap-3 sm:grid-cols-2">
        {(s.preset === 'daily' || s.preset === 'weekdays') && (
          <Field label={tr('time')} error={error}>
            {(p) => <Input {...p} type="time" value={s.time} onChange={(e) => set({ time: e.target.value })} />}
          </Field>
        )}
        {s.preset === 'interval' && (
          <Field label={tr('everyHowManyMinutes')} error={error} help={tr('eG1560Hourly')}>
            {(p) => <Input {...p} type="number" min={1} max={10080} value={s.minutes} onChange={(e) => set({ minutes: Number(e.target.value) })} />}
          </Field>
        )}
        {s.preset === 'cron' && (
          <Field label={tr('cronExpression')} error={error ?? preview.data?.error ?? undefined} help={tr('minuteHourDayMonthDay')}>
            {(p) => <Input {...p} value={s.cron} onChange={(e) => set({ cron: e.target.value })} placeholder="0 9 * * 1-5" className="font-mono" />}
          </Field>
        )}
        <Field label={tr('afterServerDowntime2')} help={CATCH_UP_OPTIONS.find((o) => o.value === s.catchUp)?.help}>
          {(p) => (
            <Select {...p} value={s.catchUp} onChange={(e) => set({ catchUp: e.target.value as Draft['schedule']['catchUp'] })}>
              {CATCH_UP_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={tr('timeZone')}>
          {(p) => (
            <Select {...p} value={s.timezone} onChange={(e) => set({ timezone: e.target.value })}>
              {['Europe/Warsaw', 'UTC', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo'].map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {preview.data && preview.data.nextRuns.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          <CalendarClock className="size-3.5" aria-hidden /> {tr('next')}
          {preview.data.nextRuns.map((r) => (
            <span key={r} className="rounded-xs border border-line px-1.5 py-0.5 font-mono">
              {formatDateParts(r, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

function WebhookEditor({
  draft,
  update,
  options,
  error,
  polling,
}: {
  draft: Draft;
  update: (p: Partial<Draft>) => void;
  options: AutomationOptions | undefined;
  error: string | undefined;
  polling?: boolean;
}) {
  const apps = options?.apps ?? [];
  const app = apps.find((a) => a.slug === draft.webhook.source);
  const about = eventHelp(draft.webhook.source, draft.webhook.event);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label={tr('integration')} error={error} help={apps.length === 0 ? tr('noIntegrationsAvailableOnThe') : undefined}>
        {(p) => (
          <Select
            {...p}
            value={draft.webhook.source}
            onChange={(e) => {
              const next = apps.find((a) => a.slug === e.target.value);
              update({ webhook: { source: e.target.value, event: next?.events[0]?.event ?? '' } });
            }}
          >
            {apps.map((a) => (
              <option key={a.slug} value={a.slug}>
                {a.name}
              </option>
            ))}
            {!app && <option value={draft.webhook.source}>{draft.webhook.source}</option>}
          </Select>
        )}
      </Field>
      <Field
        label={tr('event')}
        help={
          polling ? undefined : (
            <Link to="/settings" search={{ tab: 'automations-integrations' } as never} className="underline">
              {tr('setUpAWebhookOr')}
            </Link>
          )
        }
      >
        {(p) => (
          <Select {...p} value={draft.webhook.event} onChange={(e) => update({ webhook: { ...draft.webhook, event: e.target.value } })}>
            {(app?.events ?? []).map((e) => (
              <option key={e.event} value={e.event}>
                {e.label}
              </option>
            ))}
            {!app?.events.some((e) => e.event === draft.webhook.event) && <option value={draft.webhook.event}>{draft.webhook.event}</option>}
          </Select>
        )}
      </Field>
      <div className="space-y-2 empty:hidden sm:col-span-2">
        {about && <p className="text-small text-pretty text-muted">{about}</p>}
        <TriggerProblems source={draft.webhook.source} event={draft.webhook.event} polling={polling ?? false} />
      </div>
    </div>
  );
}
