import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { Device, DevicesResponse } from '@hive/contracts';
import { api } from '@/lib/api';
import { Field, Select } from '@/ui';
import { useSession } from './session';
import { ServerSandboxWarning, useServerAgents } from './ServerSandbox';
import { shellMessages } from './messages';

/** same key as the runners module (shared cache of GET /api/runners/devices) */
const devicesKey = (orgId: string) => ['runners', 'devices', orgId] as const;

export function useRunnerDeviceList() {
  const { org } = useSession();
  return useQuery({
    queryKey: devicesKey(org.id),
    queryFn: async (): Promise<Device[]> => {
      try {
        return (await api.get<DevicesResponse>('/api/runners/devices')).devices;
      } catch {
        return []; // runners module not installed
      }
    },
    staleTime: 30_000,
  });
}

export function runnerLabel(target: string | null | undefined, devices: Device[] = []): string {
  const { t } = shellMessages;
  if (!target || target === 'my-device') return t('runner.default');
  if (target === 'server') return t('runner.server');
  const id = target.startsWith('device:') ? target.slice('device:'.length) : target;
  return t('runner.device', { name: devices.find((d) => d.id === id)?.name ?? t('runner.unknownName') });
}

/** Settings → Devices, where the preferred device (the only default, D65) is set. */
const DEVICES_SETTINGS = { to: '/settings', search: { tab: 'devices' } as never } as const;

/**
 * D65: the one link from every per-start device choice to the only default ("Preferred" in
 * Settings → Devices).
 */
export function RunnerSettingsLink({ className }: { className?: string }) {
  return (
    <Link {...DEVICES_SETTINGS} className={className ?? 'font-medium text-link hover:text-link-hover hover:underline'}>
      {shellMessages.t('runner.settingsLink')}
    </Link>
  );
}

/**
 * Where one run executes (D60, D65): empty = "Default: your preferred device" (Settings → Devices,
 * the only default), or one of the viewer's own devices. Only the viewer's devices are offered:
 * the viewer pays for the run and a device runs only its owner's runs (D60 c1). `my-device`
 * means the same as empty (`resolveRunRunner`) and shows as the default. The server is offered
 * only in the transitional server mode (D60 h2, PLQ-575); a stored `server` value then shows as
 * such and means "no choice" (the payer's device runs it).
 */
export function RunnerSelect({
  value,
  onChange,
  id,
  className,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
  autoFocus,
}: {
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  id?: string;
  className?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  autoFocus?: boolean;
}) {
  const { t } = shellMessages;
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
      // a <Field> label names it; the fallback is for bare selects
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

/**
 * D65: `RunnerSelect` with its label and the one help line ("Default: your preferred device" is set
 * in Settings → Devices) plus the server sandbox warning. For per-start choices in forms.
 */
export function RunnerField({ label, value, onChange, autoFocus }: { label: string; value: string | null | undefined; onChange: (value: string | null) => void; autoFocus?: boolean }) {
  const { t } = shellMessages;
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

/**
 * PLQ-574 (D60, b2): "Where to run" of a workflow or an automation: one device of its author
 * (owner), or empty = any of the author's online devices. Only the author's own devices are
 * offered (c1); a stored device that is not the author's (e.g. after the author changed) shows as
 * such and blocks automatic starts until someone picks again.
 */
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
  const { t } = shellMessages;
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

/** PLQ-574: `RunWhereSelect` with its label and the rule in one line (workflow and automation editors). */
export function RunWhereField(props: { value: string | null | undefined; onChange: (value: string | null) => void; authorId: string | null | undefined; disabled?: boolean }) {
  const { t } = shellMessages;
  return (
    <Field label={t('runWhere.label')} help={t('runWhere.help')}>
      {(field) => <RunWhereSelect {...props} id={field.id} {...(field['aria-describedby'] ? { 'aria-describedby': field['aria-describedby'] } : {})} />}
    </Field>
  );
}
