import { useId, useState } from 'react';
import { Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { DEFAULT_DEVICE_SANDBOX, MAX_DEVICE_SANDBOX_PATHS, type Device, type DeviceSandboxPath } from '@hive/contracts';
import { useServerCapability } from '@/shell';
import { Badge, Button, Dialog, Field, Input, Select, Switch, toast } from '@/ui';
import { useSetDeviceSandbox } from './api';
import { deviceSandboxState, isSensitiveSandboxPath, newPathProblem, normalizeSandboxPath, type NewPathProblem } from './sandbox';
import { sandboxMessages } from './sandbox.messages';

const { t } = sandboxMessages;

/**
 * PLQ-554 (D53): a device's sandbox in its row: a chip for the state (warning, never amber: nothing
 * waits for a person), one line of explanation and, for the owner, the settings.
 */
export function DeviceSandboxSummary({ device, mine }: { device: Device; mine: boolean }) {
  const [open, setOpen] = useState(false);
  const { state, reason } = deviceSandboxState(device);
  const paths = (device.sandbox ?? DEFAULT_DEVICE_SANDBOX).paths.length;
  const chip =
    state === 'bwrap' || state === 'seatbelt' ? (
      <Badge tone="success">{t(state === 'bwrap' ? 'chip.bwrap' : 'chip.seatbelt')}</Badge>
    ) : state === 'on' ? (
      <Badge>{t('chip.on')}</Badge>
    ) : state === 'off' ? (
      <Badge tone="warning">{t('chip.off')}</Badge>
    ) : state === 'unavailable' ? (
      <Badge tone="warning">{t('chip.unavailable')}</Badge>
    ) : (
      <Badge tone="warning">{t('chip.none')}</Badge>
    );
  const hint =
    state === 'bwrap' || state === 'seatbelt'
      ? t('hint.on')
      : state === 'on'
        ? t('hint.offline')
        : state === 'off'
          ? t('hint.off')
          : state === 'windows'
            ? t('hint.windows')
            : state === 'old_runner'
              ? t('hint.oldRunner')
              : `${t('hint.unavailable', { reason: reason ?? '' })}${/linux/i.test(device.os) ? ` ${t('hint.linux')}` : ''}`;
  return (
    <div className="mt-2 space-y-1 text-xs" data-testid="device-sandbox">
      <p className="flex flex-wrap items-center gap-2">
        <ShieldCheck className="size-3.5 text-muted" aria-hidden />
        {chip}
        {paths > 0 && state !== 'off' && <Badge>{t('chip.paths', { count: paths })}</Badge>}
        {mine && (
          <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
            {t('edit')}
          </Button>
        )}
      </p>
      <p className="text-muted">{hint}</p>
      {open && <SandboxDialog device={device} onClose={() => setOpen(false)} />}
    </div>
  );
}

const PROBLEM_KEY: Record<NewPathProblem, Parameters<typeof t>[0]> = {
  empty: 'problem.empty',
  too_long: 'problem.too_long',
  control: 'problem.control',
  absolute: 'problem.absolute',
  root: 'problem.root',
  home: 'problem.home',
  dots: 'problem.dots',
  duplicate: 'problem.duplicate',
  limit: 'problem.limit',
};

function problemText(p: NewPathProblem): string {
  return p === 'limit' ? t('problem.limit', { max: MAX_DEVICE_SANDBOX_PATHS }) : sandboxMessages.tKey(PROBLEM_KEY[p]);
}

/** The owner's sandbox settings of one device: the switch and the extra paths. */
export function SandboxDialog({ device, onClose }: { device: Device; onClose: () => void }) {
  const initial = device.sandbox ?? DEFAULT_DEVICE_SANDBOX;
  const [enabled, setEnabled] = useState(initial.enabled);
  const [paths, setPaths] = useState<DeviceSandboxPath[]>(initial.paths);
  const [draft, setDraft] = useState('');
  const [access, setAccess] = useState<DeviceSandboxPath['access']>('read');
  const [problem, setProblem] = useState<NewPathProblem | null>(null);
  const save = useSetDeviceSandbox();
  const problemId = useId();
  const serverSupports = useServerCapability('device-sandbox') !== false;
  const windows = deviceSandboxState({ ...device, sandbox: { enabled: true, paths: [] } }).state === 'windows';

  const add = () => {
    const p = newPathProblem(draft, access, paths);
    setProblem(p);
    if (p) return;
    setPaths([...paths, { path: normalizeSandboxPath(draft), access }]);
    setDraft('');
  };
  const submit = () =>
    save.mutate(
      { id: device.id, sandbox: { enabled, paths } },
      {
        onSuccess: () => {
          toast.success(t('saved'));
          onClose();
        },
        onError: (err) => toast.error(t('saveFailed'), { description: (err as Error).message }),
      },
    );
  const draftSensitive = draft.trim() !== '' && newPathProblem(draft, access, []) === null && isSensitiveSandboxPath(draft);

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={t('dialog.title', { device: device.name })}
      description={t('dialog.description')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={!serverSupports} onClick={submit}>
            {t('save')}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        {!serverSupports && (
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted" role="note">
            <Badge tone="warning">{t('chip.unavailable')}</Badge>
            {t('hint.serverOld')}
          </p>
        )}
        {windows && (
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted" role="note">
            <Badge tone="warning">{t('chip.none')}</Badge>
            {t('dialog.windows')}
          </p>
        )}
        <label className="flex items-start gap-3">
          <Switch checked={enabled} onChange={setEnabled} label={t('dialog.switch')} />
          <span>
            {t('dialog.switch')}
            <span className="block text-xs text-muted">{t('dialog.switchHint')}</span>
          </span>
        </label>
        {!enabled && (
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted" role="note">
            <Badge tone="warning">{t('chip.off')}</Badge>
            {t('dialog.offWarning')}
          </p>
        )}
        <dl className="space-y-2 rounded-lg border border-border bg-surface-2 p-3 text-xs">
          <div>
            <dt className="font-medium">{t('dialog.sees')}</dt>
            <dd className="text-muted">{t('dialog.seesList')}</dd>
          </div>
          <div>
            <dt className="font-medium">{t('dialog.hidden')}</dt>
            <dd className="text-muted">{t('dialog.hiddenList')}</dd>
          </div>
        </dl>
        <section className="space-y-2" aria-label={t('dialog.paths')}>
          <h3 className="font-medium">{t('dialog.paths')}</h3>
          {paths.length === 0 ? (
            <p className="text-xs text-muted">{t('dialog.pathsEmpty')}</p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {paths.map((p, i) => (
                <li key={`${p.access}:${p.path}`} className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <code className="min-w-0 flex-1 font-mono text-xs break-all">{p.path}</code>
                  {isSensitiveSandboxPath(p.path) && (
                    <Badge tone="warning" title={t('dialog.sensitive')}>
                      {t('chip.sensitive')}
                      <span className="sr-only">: {t('dialog.sensitive')}</span>
                    </Badge>
                  )}
                  <Select
                    controlSize="sm"
                    aria-label={t('dialog.access')}
                    value={p.access}
                    onChange={(e) => setPaths(paths.map((q, j) => (j === i ? { ...q, access: e.target.value === 'write' ? 'write' : 'read' } : q)))}
                    className="w-auto"
                  >
                    <option value="read">{t('access.read')}</option>
                    <option value="write">{t('access.write')}</option>
                  </Select>
                  <Button size="icon-sm" variant="ghost" aria-label={t('dialog.remove', { path: p.path })} onClick={() => setPaths(paths.filter((_, j) => j !== i))}>
                    <Trash2 className="size-4" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <Field label={t('dialog.path')} className="min-w-40 flex-1">
              {(field) => (
                <Input
                  {...field}
                  aria-invalid={problem ? true : undefined}
                  aria-describedby={problem ? problemId : undefined}
                  value={draft}
                  onChange={(e) => {
                    setDraft(e.target.value);
                    setProblem(null);
                  }}
                  placeholder="~/datasets"
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  className="font-mono"
                />
              )}
            </Field>
            <Field label={t('dialog.access')}>
              {(field) => (
                <Select {...field} value={access} onChange={(e) => setAccess(e.target.value === 'write' ? 'write' : 'read')}>
                  <option value="read">{t('access.read')}</option>
                  <option value="write">{t('access.write')}</option>
                </Select>
              )}
            </Field>
            <Button type="submit" variant="outline" icon={<Plus className="size-4" />}>
              {t('dialog.add')}
            </Button>
          </form>
          {problem && (
            <p id={problemId} className="text-xs text-danger" role="alert">
              {problemText(problem)}
            </p>
          )}
          {draftSensitive && (
            <p className="flex flex-wrap items-center gap-2 text-xs text-muted" role="note">
              <Badge tone="warning">{t('chip.sensitive')}</Badge>
              {t('dialog.sensitive')}
            </p>
          )}
          <p className="text-xs text-muted">{t('dialog.pathsHint')}</p>
        </section>
      </div>
    </Dialog>
  );
}
