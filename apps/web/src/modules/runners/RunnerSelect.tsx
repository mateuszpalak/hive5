import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { devicesResponseSchema, type Device } from '@hive/contracts';
import { api, RunnerSettingsLink, ServerSandboxWarning, useServerAgents, useSession, type RunnerFieldProps, type RunnerSelectProps, type RunWhereFieldProps } from '@/shell';
import { Field, Select } from '@/ui';
import { runnerSelectMessages } from './runner-select.messages';

const devicesKey = (orgId: string) => ['runners', 'devices', orgId] as const;

export function useRunnerDeviceList() {
  const { org } = useSession();
  return useQuery({
    queryKey: devicesKey(org.id),
    queryFn: async (): Promise<Device[]> => {
      try {
        return (await api.get('/api/runners/devices', devicesResponseSchema)).devices;
      } catch {
        return [];
      }
    },
    staleTime: 30_000,
  });
}

export function RunnerSelect({ value, onChange, id, className, 'aria-label': ariaLabel, 'aria-describedby': describedBy, autoFocus }: RunnerSelectProps) {
  const { t } = runnerSelectMessages;
  const { user } = useSession();
  const devices = useRunnerDeviceList();
  const serverAgents = useServerAgents();
  const own = (devices.data ?? []).filter((d) => !d.revokedAt && d.ownerId === user.id);
  const v = value && value !== 'my-device' ? value : '';
  const unknown = v.startsWith('device:') && !own.some((d) => `device:${d.id}` === v);
  return (
    <Select
      id={id}
      className={className}
      aria-label={id ? ariaLabel : (ariaLabel ?? t('runner.where'))}
      aria-describedby={describedBy}
      autoFocus={autoFocus}
      value={v}
      onChange={(e) => onChange(e.target.value || null)}
    >
      <option value="">{t('runner.default')}</option>
      {(serverAgents || v === 'server') && <option value="server">{t(serverAgents ? 'runner.server' : 'runner.serverOff')}</option>}
      {own.map((d) => (
        <option key={d.id} value={`device:${d.id}`}>
          {d.name} · {d.online ? t('runWhere.online') : t('runWhere.offline')}
        </option>
      ))}
      {unknown && <option value={v}>{t('runner.unknownDevice')}</option>}
    </Select>
  );
}

export function RunnerField({ label, value, onChange, autoFocus }: RunnerFieldProps) {
  const { t } = runnerSelectMessages;
  return (
    <Field
      label={label}
      help={
        <>
          {t('runner.help')} <RunnerSettingsLink />.
        </>
      }
    >
      {(p) => (
        <>
          <RunnerSelect {...p} value={value} onChange={onChange} {...(autoFocus ? { autoFocus } : {})} />
          <ServerSandboxWarning target={value ?? null} />
        </>
      )}
    </Field>
  );
}

export function RunWhereSelect({
  value,
  onChange,
  authorId,
  id,
  disabled,
  'aria-describedby': describedBy,
}: {
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  authorId: string | null | undefined;
  id?: string;
  disabled?: boolean;
  'aria-describedby'?: string;
}) {
  const { t } = runnerSelectMessages;
  const devices = useRunnerDeviceList();
  const own = (devices.data ?? []).filter((d) => !d.revokedAt && d.ownerId === authorId);
  const v = value && value !== 'my-device' ? value : '';
  const unknown = v.startsWith('device:') && !own.some((d) => `device:${d.id}` === v);
  return (
    <Select id={id} aria-label={id ? undefined : t('runWhere.label')} aria-describedby={describedBy} disabled={disabled} value={v} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{t('runWhere.any')}</option>
      {own.map((d) => (
        <option key={d.id} value={`device:${d.id}`}>
          {d.name} · {d.online ? t('runWhere.online') : t('runWhere.offline')}
        </option>
      ))}
      {unknown && <option value={v}>{t('runWhere.notAuthors')}</option>}
    </Select>
  );
}

function RunWhereHelp() {
  const { t } = runnerSelectMessages;
  const [open, setOpen] = useState(false);
  return (
    <>
      {open ? t('runWhere.details') : t('runWhere.help')}{' '}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="rounded-xs font-medium text-ink underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        {open ? t('runWhere.less') : t('runWhere.more')}
      </button>
    </>
  );
}

export function RunWhereField(props: RunWhereFieldProps) {
  const { t } = runnerSelectMessages;
  return (
    <Field label={t('runWhere.label')} help={<RunWhereHelp />}>
      {(field) => <RunWhereSelect {...props} id={field.id} {...(field['aria-describedby'] ? { 'aria-describedby': field['aria-describedby'] } : {})} />}
    </Field>
  );
}
