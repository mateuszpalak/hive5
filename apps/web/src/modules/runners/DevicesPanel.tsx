import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, KeyRound, Laptop, MoreHorizontal, Plus } from 'lucide-react';
import type { Device } from '@hive/contracts';
import { SettingsPageAction, platform, useSession } from '@/shell';
import { Button, ConfirmDialog, Dialog, Field, Input, ListEmpty, ListSection, Menu, Select, Spinner, toast, copyWithToast } from '@/ui';
import { detectOs, useDevices, useRegisterDevice, useRevokeDevice } from './api';
import { DownloadDesktopButton } from './AddDevice';
import { AddServerButton, AddServerDialog } from './AddVpsDialog';
import { ApprovePairingDialog } from './ApprovePairing';
import { OpenPreviews } from './OpenPreviews';
import { EnvironmentConsents } from './EnvironmentConsents';
import { DeviceColumns, DeviceRow } from './DeviceRow';
import { UpdateAllButton } from './DeviceUpdate';
import { formatUserCode, pairCodeFromUrl } from './pairing';
import { useDeviceProviderLogins } from './ProviderLogin';
import { ThisDeviceCard } from './ThisDevice';
import { HostClaimCard } from './HostRunner';
import { runnersMessages } from './messages';
import { errorMessage } from '@hive/contracts';

const { t, rich } = runnersMessages;

export function DevicesPanel() {
  const { user } = useSession();
  const devices = useDevices();
  const [registering, setRegistering] = useState(false);
  const [revoking, setRevoking] = useState<Device | null>(null);
  const [pairCode, setPairCode] = useState<string | null>(() => pairCodeFromUrl(window.location.search));
  const [codeFromLink, setCodeFromLink] = useState(() => pairCodeFromUrl(window.location.search) !== null);
  const [enteringCode, setEnteringCode] = useState(false);
  const [addingServer, setAddingServer] = useState(() => new URLSearchParams(window.location.search).has('addVps'));
  const revoke = useRevokeDevice();
  const remoteLogin = (devices.data ?? []).some((d) => d.ownerId === user.id && d.online && d.providerLogin !== undefined);
  const providerLogins = useDeviceProviderLogins(remoteLogin);
  const localDevice = useQuery({ queryKey: ['runners', 'local', 'binding'], queryFn: () => platform.localDevice(), enabled: platform.kind === 'desktop', staleTime: 30_000 });

  const closePairing = () => {
    setPairCode(null);
    const url = new URL(window.location.href);
    if (url.searchParams.has('pair')) {
      url.searchParams.delete('pair');
      window.history.replaceState({}, '', url.toString());
    }
  };

  return (
    <div className="space-y-5">
      <ThisDeviceCard devices={devices.data ?? []} />
      <HostClaimCard />
      <OpenPreviews />
      <ListSection
        title={t('devices.yours')}
        description={t('devices.description')}
        actions={
          <>
            <UpdateAllButton devices={(devices.data ?? []).filter((d) => d.ownerId === user.id && d.id !== localDevice.data?.deviceId)} />
            {(devices.data ?? []).length > 0 && <AddServerButton onClick={() => setAddingServer(true)} />}
            <Menu
              align="end"
              items={[{ label: t('devices.manualToken'), icon: <Plus className="size-4" />, onSelect: () => setRegistering(true) }]}
              trigger={(p) => (
                <Button {...p} size="icon-sm" variant="ghost" aria-label={t('devices.addMore')} title={t('devices.addMore')}>
                  <MoreHorizontal className="size-4" />
                </Button>
              )}
            />
          </>
        }
      >
        <SettingsPageAction>
          <Button variant="secondary" icon={<KeyRound className="size-4" />} onClick={() => setEnteringCode(true)}>
            {t('devices.pairCode')}
          </Button>
        </SettingsPageAction>
        {devices.isLoading ? (
          <div className="flex justify-center p-6">
            <Spinner />
          </div>
        ) : (devices.data ?? []).length === 0 ? (
          <ListEmpty
            icon={<Laptop />}
            title={t('devices.emptyTitle')}
            action={
              <>
                {!platform.core.available && <DownloadDesktopButton />}
                <AddServerButton size="md" onClick={() => setAddingServer(true)} />
              </>
            }
          >
            {platform.core.available ? t('devices.emptyDesktop') : t('devices.empty')}
          </ListEmpty>
        ) : (
          <div data-list-group>
            <DeviceColumns />
            <ul role="list" aria-label={t('devices.title')} className="divide-y divide-line sm:border-t sm:border-line">
              {(devices.data ?? []).map((d) => (
                <DeviceRow key={d.id} device={d} here={localDevice.data?.deviceId === d.id} login={providerLogins.data?.find((l) => l.deviceId === d.id)} onRemove={() => setRevoking(d)} />
              ))}
            </ul>
          </div>
        )}
        <p className="text-xs text-muted">{t('devices.privateRetention')}</p>
      </ListSection>
      <EnvironmentConsents />
      {addingServer && <AddServerDialog onClose={() => setAddingServer(false)} />}
      {registering && <RegisterDialog onClose={() => setRegistering(false)} />}
      {enteringCode && (
        <EnterCodeDialog
          onClose={() => setEnteringCode(false)}
          onCode={(code) => {
            setEnteringCode(false);
            setCodeFromLink(false);
            setPairCode(code);
          }}
        />
      )}
      {pairCode && <ApprovePairingDialog code={pairCode} requireRetype={codeFromLink} onClose={closePairing} />}
      <ConfirmDialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        onConfirm={() =>
          revoking &&
          revoke.mutate(revoking.id, {
            onSuccess: () => {
              toast.success(t('devices.removed'));
              setRevoking(null);
            },
            onError: (err) => toast.error(t('deleteFailed'), { description: errorMessage(err) }),
          })
        }
        loading={revoke.isPending}
        danger
        title={t('devices.removeTitle', { name: revoking?.name ?? '' })}
        description={t('devices.removeDescription')}
        confirmLabel={t('delete')}
      />
    </div>
  );
}

function EnterCodeDialog({ onClose, onCode }: { onClose: () => void; onCode: (code: string) => void }) {
  const [code, setCode] = useState('');
  const valid = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code);
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('enterCode.title')}
      description={rich('enterCode.description', { command: <code className="font-mono text-xs [overflow-wrap:anywhere]">hive5-core pair --server {platform.absoluteUrl('/')}</code> })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" disabled={!valid} onClick={() => onCode(code)}>
            {t('enterCode.next')}
          </Button>
        </>
      }
    >
      <Field label={t('enterCode.code')}>
        {(p) => <Input {...p} value={code} onChange={(e) => setCode(formatUserCode(e.target.value))} placeholder="KQ7M-4XPD" className="font-mono tracking-widest" data-autofocus />}
      </Field>
    </Dialog>
  );
}

function RegisterDialog({ onClose }: { onClose: () => void }) {
  const register = useRegisterDevice();
  const [name, setName] = useState(() => (platform.kind === 'desktop' ? t('thisComputer') : ''));
  const [os, setOs] = useState(detectOs());
  const [token, setToken] = useState<string | null>(null);
  const serverUrl = platform.serverUrl() || window.location.origin;

  if (token) {
    return (
      <Dialog
        open
        onClose={onClose}
        title={t('register.added')}
        description={t('register.copyNow')}
        footer={
          <Button variant="primary" onClick={onClose}>
            {t('register.done')}
          </Button>
        }
      >
        <div className="space-y-3 text-sm">
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded bg-surface-2 px-2 py-1.5 font-mono text-xs">{token}</code>
            <Button size="icon-sm" variant="ghost" aria-label={t('register.copyToken')} onClick={() => void copyWithToast(token, { copied: t('register.tokenCopied') })}>
              <Copy className="size-4" />
            </Button>
          </div>
          <p className="text-muted">
            {rich('register.howTo', {
              url: <code className="font-mono text-xs">{serverUrl.replace(/^http/, 'ws')}/ws/runner</code>,
              header: <code className="font-mono text-xs">Authorization: Bearer &lt;token&gt;</code>,
              command: <code className="font-mono text-xs">hive5-core runner --server {serverUrl} --device-token &lt;token&gt;</code>,
              pair: <code className="font-mono text-xs">hive5-core pair</code>,
            })}
          </p>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('register.title')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            loading={register.isPending}
            disabled={!name.trim()}
            onClick={() =>
              register.mutate({ name: name.trim(), os }, { onSuccess: (res) => setToken(res.token), onError: (err) => toast.error(t('register.failed'), { description: errorMessage(err) }) })
            }
          >
            {t('add')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={t('register.name')}>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('register.namePlaceholder')} data-autofocus />}</Field>
        <Field label={t('register.os')}>
          {(p) => (
            <Select {...p} value={os} onChange={(e) => setOs(e.target.value)}>
              <option value="">–</option>
              {['macOS', 'Windows', 'Linux'].map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
    </Dialog>
  );
}
