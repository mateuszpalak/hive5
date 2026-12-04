import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, KeyRound, Laptop, Plus, Star, Trash2 } from 'lucide-react';
import { PREVIEW_FEATURE_IDS, type Device } from '@hive/contracts';
import { formatDateParts, platform, useFeature, useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, Dialog, Field, Input, ListEmpty, Select, Spinner, StatusDot, toast } from '@/ui';
import { detectOs, useDevices, usePreferredDevice, useRegisterDevice, useRevokeDevice, useSetMyDevice, useSetPreferredDevice } from './api';
import { AddVpsButton } from './AddVpsDialog';
import { ApprovePairingDialog } from './ApprovePairing';
import { HerdrToggles } from './HerdrSettings';
import { OrcaToggle } from './OrcaSettings';
import { RexToggles } from './RexSettings';
import { DeviceSandboxSummary } from './SandboxSettings';
import { formatUserCode, pairCodeFromUrl } from './pairing';
import { DeviceLoginRow, useDeviceProviderLogins } from './ProviderLogin';
import { ThisDeviceCard } from './ThisDevice';
import { HostClaimCard } from './HostRunner';
import { runnersMessages } from './messages';

const { t, rich } = runnersMessages;

const ago = (iso: string | null) => (iso ? formatDateParts(iso, { dateStyle: 'short', timeStyle: 'short' }) : t('never'));

/** Settings → Devices: devices that can run agents locally (PLAN §4a, §4b). */
export function DevicesPanel() {
  const { user } = useSession();
  const devices = useDevices();
  // D46: herdr is an experimental feature (Settings → Experimental), off by default
  const herdr = useFeature(PREVIEW_FEATURE_IDS.herdr);
  // D54: so is Orca (PLQ-544)
  const orca = useFeature(PREVIEW_FEATURE_IDS.orca);
  // and Rex, an experiment (PLQ-547)
  const rex = useFeature(PREVIEW_FEATURE_IDS.rex);
  const [registering, setRegistering] = useState(false);
  const [revoking, setRevoking] = useState<Device | null>(null);
  // headless runners: `hive5-core pair` prints a link with ?pair=CODE
  const [pairCode, setPairCode] = useState<string | null>(() => pairCodeFromUrl(window.location.search));
  /** the code came from a link (not typed): the user must retype what the device shows */
  const [codeFromLink, setCodeFromLink] = useState(() => pairCodeFromUrl(window.location.search) !== null);
  const [enteringCode, setEnteringCode] = useState(false);
  // PLQ-577: "Add server (VPS)" from the "Add a device" card links here with ?addVps=1
  const [addVpsFromLink] = useState(() => new URLSearchParams(window.location.search).has('addVps'));
  const setMyDevice = useSetMyDevice();
  // D60 (PLQ-573, d1): runs without a device choice go to the preferred device first
  const preferred = usePreferredDevice();
  const setPreferred = useSetPreferredDevice();
  const revoke = useRevokeDevice();
  // PLQ-589: the Claude login of the person's own remote devices (and a button to log them in)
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
    <div className="space-y-4">
      <ThisDeviceCard devices={devices.data ?? []} />
      <HostClaimCard />
      {/* the device list is a grouped list (D69): a heading, then one faint well with hairlines */}
      <section className="space-y-3 pt-2">
        {/* three actions: the long description gets the full width under them */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h3 className="min-w-0 flex-1 text-sm font-semibold">{t('devices.title')}</h3>
          <p className="order-last basis-full text-sm text-muted">{t('devices.description')}</p>
          <div className="flex flex-wrap gap-2">
            <AddVpsButton initialOpen={addVpsFromLink} />
            <Button size="sm" variant="outline" icon={<KeyRound className="size-4" />} onClick={() => setEnteringCode(true)}>
              {t('devices.pairCode')}
            </Button>
            <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => setRegistering(true)}>
              {t('devices.manualToken')}
            </Button>
          </div>
        </div>
        {devices.isLoading ? (
          <div className="flex justify-center rounded-xl bg-fill p-6">
            <Spinner />
          </div>
        ) : (devices.data ?? []).length === 0 ? (
          <ListEmpty>{rich('devices.empty', { command: <code className="font-mono text-xs">hive5-core pair --server {platform.absoluteUrl('/')}</code> })}</ListEmpty>
        ) : (
          <ul role="list" aria-label={t('devices.title')} className="divide-y divide-border-faint overflow-hidden rounded-xl bg-fill">
            {(devices.data ?? []).map((d) => {
              const mine = d.ownerId === user.id;
              const here = localDevice.data?.deviceId === d.id;
              const isPreferred = mine && preferred.data === d.id;
              return (
                <li key={d.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                  <span className="relative grid size-8 shrink-0 place-items-center">
                    <Laptop className="size-4 text-muted" />
                    <StatusDot status={d.online ? 'online' : 'offline'} className="absolute -right-1 -bottom-1" />
                  </span>
                  {/* at least 12rem wide: on a phone the actions wrap below instead of squeezing the switches */}
                  <div className="min-w-48 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {d.name}
                      <Badge tone={d.online ? 'success' : 'neutral'}>{d.online ? 'Online' : 'Offline'}</Badge>
                      {here && <Badge tone="accent">{t('devices.thisDevice')}</Badge>}
                      {isPreferred && (
                        <Badge tone="accent">
                          <Star aria-hidden />
                          {t('devices.preferred')}
                        </Badge>
                      )}
                      {/* D60 (c1): only admins see other people's devices; nobody else runs on them */}
                      {!mine && <Badge>{d.ownerName ? t('devices.ownedBy', { name: d.ownerName }) : t('devices.otherPerson')}</Badge>}
                      {mine && d.myDevice === false && <Badge tone="warning">{t('devices.notMyDevice')}</Badge>}
                    </p>
                    <p className="truncate text-xs text-muted">
                      {[d.os || null, d.runnerVersion ? t('devices.runner', { version: d.runnerVersion }) : null, t('devices.lastOnline', { when: ago(d.lastSeenAt) })].filter(Boolean).join(' · ')}
                    </p>
                    <DeviceSandboxSummary device={d} mine={mine} />
                    {/* this computer logs in with its own button (This device card, PLQ-587) */}
                    {mine && !here && <DeviceLoginRow device={d} login={providerLogins.data?.find((l) => l.deviceId === d.id)} />}
                    {mine && herdr && <HerdrToggles device={d} here={here} />}
                    {mine && orca && <OrcaToggle device={d} />}
                    {mine && rex && <RexToggles device={d} />}
                  </div>
                  {mine && (
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={setMyDevice.isPending && setMyDevice.variables?.id === d.id}
                      onClick={() => setMyDevice.mutate({ id: d.id, myDevice: d.myDevice === false }, { onError: (err) => toast.error(t('saveFailed'), { description: (err as Error).message }) })}
                    >
                      {d.myDevice === false ? t('devices.useAsMine') : t('devices.dontUseAsMine')}
                    </Button>
                  )}
                  {mine && d.myDevice !== false && (
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={setPreferred.isPending && setPreferred.variables === (isPreferred ? null : d.id)}
                      onClick={() => setPreferred.mutate(isPreferred ? null : d.id, { onError: (err) => toast.error(t('saveFailed'), { description: (err as Error).message }) })}
                    >
                      {isPreferred ? t('devices.unsetPreferred') : t('devices.setPreferred')}
                    </Button>
                  )}
                  <Button size="icon-sm" variant="ghost" aria-label={t('devices.remove')} onClick={() => setRevoking(d)}>
                    <Trash2 className="size-4" />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
        {/* PLQ-595 (D11, D67 c1): what a device keeps of a DM run */}
        <p className="text-xs text-muted">{t('devices.privateRetention')}</p>
      </section>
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
            onError: (err) => toast.error(t('deleteFailed'), { description: (err as Error).message }),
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
      description={t('enterCode.description')}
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
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t('register.copyToken')}
              onClick={() =>
                void navigator.clipboard
                  .writeText(token)
                  .then(() => toast.success(t('register.tokenCopied')))
                  .catch(() => toast.error(t('copyFailed')))
              }
            >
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
              register.mutate({ name: name.trim(), os }, { onSuccess: (res) => setToken(res.token), onError: (err) => toast.error(t('register.failed'), { description: (err as Error).message }) })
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
