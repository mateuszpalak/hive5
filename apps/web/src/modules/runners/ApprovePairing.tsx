import { useEffect, useState } from 'react';
import type { Device } from '@hive/contracts';
import { formatDateParts, useSession } from '@/shell';
import { Badge, Button, Dialog, Field, Input, Spinner, toast } from '@/ui';
import { useDecidePairing, usePairing } from './api';
import { formatUserCode } from './pairing';
import { runnersMessages } from './messages';
import { errorMessage, optionalErrorMessage } from '@hive/contracts';

const { t, rich } = runnersMessages;

export function ApprovePairingDialog({
  code,
  requireRetype,
  onClose,
  onApproved,
  ownMachine = false,
}: {
  code: string;
  requireRetype: boolean;
  onClose: () => void;
  onApproved?: (device: Device) => void;
  ownMachine?: boolean;
}) {
  const { user } = useSession();
  const pairing = usePairing(code);
  const decide = useDecidePairing();
  const [name, setName] = useState('');
  const [typed, setTyped] = useState('');
  const [myDevice, setMyDevice] = useState(ownMachine);
  useEffect(() => {
    if (pairing.data) setName(pairing.data.name);
  }, [pairing.data]);
  const p = pairing.data;
  const pending = p?.status === 'pending';
  const codeOk = !requireRetype || formatUserCode(typed) === p?.userCode;
  const act = (approve: boolean) =>
    decide.mutate(
      { userCode: code, approve, useAsMyDevice: approve && myDevice, ...(approve && name.trim() && name.trim() !== p?.name ? { name: name.trim() } : {}) },
      {
        onSuccess: (res) => {
          toast.success(approve ? t('approve.paired') : t('approve.rejected'));
          if (approve && res && typeof res === 'object' && 'device' in res) onApproved?.((res as { device: Device }).device);
          onClose();
        },
        onError: (err) => toast.error(t('decisionFailed'), { description: errorMessage(err) }),
      },
    );
  const details: Array<[string, React.ReactNode]> = p
    ? [
        [t('approve.fieldName'), <span className="font-medium">{p.name}</span>],
        [t('approve.fieldSystem'), [p.os || null, p.runnerVersion ? `hive5-core ${p.runnerVersion}` : null].filter(Boolean).join(', ') || t('approve.unknownIp')],
        [t('approve.fieldAddress'), <span className="font-mono">{p.requesterIp ?? t('approve.unknownIp')}</span>],
        [t('approve.fieldWhen'), p.createdAt ? formatDateParts(p.createdAt, { dateStyle: 'short', timeStyle: 'medium' }) : t('approve.unknownIp')],
        ...(p.requesterAgent ? ([[t('approve.fieldClient'), <span className="break-all">{p.requesterAgent}</span>]] as Array<[string, React.ReactNode]>) : []),
      ]
    : [];
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('approve.title')}
      footer={
        pending ? (
          <>
            <Button variant="ghost" loading={decide.isPending && decide.variables?.approve === false} onClick={() => act(false)}>
              {t('approve.reject')}
            </Button>
            <Button variant="primary" disabled={!name.trim() || !codeOk} loading={decide.isPending && decide.variables?.approve === true} onClick={() => act(true)}>
              {t('approve.confirm')}
            </Button>
          </>
        ) : (
          <Button variant="primary" onClick={onClose}>
            {t('close')}
          </Button>
        )
      }
    >
      {pairing.isLoading ? (
        <Spinner />
      ) : pairing.error || !p ? (
        <p className="text-sm text-danger">{optionalErrorMessage(pairing.error) ?? t('approve.notFound')}</p>
      ) : !pending ? (
        <p className="text-sm text-muted">{p.status === 'expired' ? t('approve.expired') : t('approve.decided')}</p>
      ) : (
        <div className="space-y-3 text-sm">
          <p>
            {rich('approve.wants', {
              name: <span className="font-medium">{p.name}</span>,
              details: '',
              email: <span className="font-medium">{user.email}</span>,
            })}
          </p>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-lg border border-border bg-surface-2 p-3 text-xs" data-testid="pairing-details">
            {details.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted">{label}</dt>
                <dd className="min-w-0">{value}</dd>
              </div>
            ))}
          </dl>
          <div className="space-y-1">
            <Badge tone="warning">{t('approve.badge')}</Badge>
            <p className="text-xs text-muted">
              {t('approve.warning')} {t('approve.notYou')}
            </p>
          </div>
          {requireRetype ? (
            <Field label={t('approve.retype')} help={t('approve.retypeHelp')}>
              {(fp) => <Input {...fp} value={typed} onChange={(e) => setTyped(formatUserCode(e.target.value))} placeholder="KQ7M-4XPD" className="font-mono tracking-widest" data-autofocus />}
            </Field>
          ) : (
            <>
              <p className="text-center font-mono text-xl font-semibold tracking-widest">{p.userCode}</p>
              <p className="text-xs text-muted">{t('approve.check')}</p>
            </>
          )}
          <Field label={t('deviceName')}>{(fp) => <Input {...fp} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5" checked={myDevice} onChange={(e) => setMyDevice(e.target.checked)} />
            <span>
              {t('approve.myComputer')}
              <span className="block text-xs text-muted">{t('approve.myComputerHint')}</span>
            </span>
          </label>
        </div>
      )}
    </Dialog>
  );
}
