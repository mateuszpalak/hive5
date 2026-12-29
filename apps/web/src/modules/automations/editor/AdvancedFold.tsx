import { useId, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { RunWhereField, useRunnerDeviceList, useSession } from '@/shell';
import { Collapse, Field, Select, Textarea, cn } from '@/ui';
import { CATCH_UP_OPTIONS, type Draft } from '../logic';
import type { AutomationOptions } from '../types';
import { automationsMessages } from '../messages';
import type { UpdateDraft } from './parts';
import { advancedChanges } from './steps';
import { VariableField } from './VariableField';
import { variableGroups } from './variables';
import { wizardMessages } from './wizard.messages';

const { t: tr } = automationsMessages;
const { t } = wizardMessages;

const TIME_ZONES = ['Europe/Warsaw', 'UTC', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo'];

function ScheduleDetails({ draft, update }: { draft: Draft; update: UpdateDraft }) {
  const s = draft.schedule;
  const set = (patch: Partial<Draft['schedule']>) => update({ schedule: { ...s, ...patch } });
  const zones = TIME_ZONES.includes(s.timezone) ? TIME_ZONES : [s.timezone, ...TIME_ZONES];
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label={tr('timeZone')}>
        {(p) => (
          <Select {...p} value={s.timezone} onChange={(e) => set({ timezone: e.target.value })}>
            {zones.map((zone) => (
              <option key={zone} value={zone}>
                {zone}
              </option>
            ))}
          </Select>
        )}
      </Field>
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
    </div>
  );
}

export function AdvancedFold({ draft, update, options }: { draft: Draft; update: UpdateDraft; options: AutomationOptions | undefined }) {
  const { user, hasRole } = useSession();
  const devices = useRunnerDeviceList();
  const [open, setOpen] = useState(false);
  const id = useId();
  const deviceName = devices.data?.find((d) => `device:${d.id}` === draft.runWhere)?.name;
  const changes = advancedChanges(draft, deviceName).join(' · ');
  return (
    <section className="border-t border-line pt-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="group flex min-h-control-lg w-full items-center gap-2 rounded-md text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-touch"
      >
        <ChevronRight aria-hidden className={cn('size-4 shrink-0 text-subtle transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
        <span className="shrink-0 font-medium">{t('advanced')}</span>
        {!open && changes && <span className="min-w-0 text-small [overflow-wrap:anywhere] text-muted">{changes}</span>}
      </button>
      <Collapse id={id} open={open}>
        <div className="flex flex-col gap-3.5 pt-2 pb-1">
          {draft.triggerKind === 'schedule' && <ScheduleDetails draft={draft} update={update} />}
          <RunWhereField value={draft.runWhere ?? null} onChange={(runWhere) => update({ runWhere })} authorId={draft.ownerId} disabled={draft.ownerId !== user.id && !hasRole('admin')} />
          {draft.triggerKind !== 'schedule' && (
            <Field label={tr('deduplicationKey')} help={`${tr('aKeyHandledBeforeGives')} ${tr('emptyTheKeyTheIntegration')}`}>
              {(p) => (
                <VariableField
                  {...p}
                  value={draft.dedupeKey}
                  onChange={(dedupeKey) => update({ dedupeKey })}
                  groups={variableGroups(draft, options)}
                  placeholder={tr('eG', { example: '{{issue.id}}' })}
                  className="font-mono text-sm"
                />
              )}
            </Field>
          )}
          <Field label={tr('description')} help={tr('optionalWhatItDoesAnd')}>
            {(p) => <Textarea {...p} value={draft.description} onChange={(e) => update({ description: e.target.value })} rows={2} />}
          </Field>
        </div>
      </Collapse>
    </section>
  );
}
