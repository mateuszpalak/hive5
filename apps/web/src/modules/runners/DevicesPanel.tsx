import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, KeyRound, Laptop, Plus, Share2, Trash2 } from 'lucide-react';
import { PREVIEW_FEATURE_IDS, type Device } from '@hive/contracts';
import { formatDateParts, platform, useFeature, useSession } from '@/shell';
import { Badge, Button, Card, CardHeader, ConfirmDialog, Dialog, Field, Input, Select, Spinner, StatusDot, toast } from '@/ui';
import { detectOs, useDecidePairing, useDevices, useMembers, usePairing, useRegisterDevice, useRevokeDevice, useSetMyDevice, useShareDevice } from './api';
import { AddVpsButton } from './AddVpsDialog';
import { HerdrToggles } from './HerdrSettings';
import { OrcaToggle } from './OrcaSettings';
import { RexToggles } from './RexSettings';
import { DeviceSandboxSummary } from './SandboxSettings';
import { formatUserCode, pairCodeFromUrl } from './pairing';
import { ThisDeviceCard } from './ThisDevice';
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
  const members = useMembers();
  const [registering, setRegistering] = useState(false);
  const [sharing, setSharing] = useState<Device | null>(null);
  const [revoking, setRevoking] = useState<Device | null>(null);
  // headless runners: `hive5-core pair` prints a link with ?pair=CODE
  const [pairCode, setPairCode] = useState<string | null>(() => pairCodeFromUrl(window.location.search));
  /** the code came from a link (not typed): the user must retype what the device shows */
  const [codeFromLink, setCodeFromLink] = useState(() => pairCodeFromUrl(window.location.search) !== null);
  const [enteringCode, setEnteringCode] = useState(false);
  const setMyDevice = useSetMyDevice();
  const revoke = useRevokeDevice();
  const localDevice = useQuery({ queryKey: ['runners', 'local', 'binding'], queryFn: () => platform.localDevice(), enabled: platform.kind === 'desktop', staleTime: 30_000 });
  const memberName = (id: string) => members.data?.members.find((m) => m.userId === id)?.user.name ?? t('someone');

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
      <ThisDeviceCard devices={devices.data ?? []} memberName={memberName} />
      <Card>
        <CardHeader
          title={t('devices.title')}
          description={t('devices.description')}
          actions={
            <div className="flex flex-wrap gap-2">
              <AddVpsButton />
              <Button size="sm" variant="outline" icon={<KeyRound className="size-4" />} onClick={() => setEnteringCode(true)}>
                {t('devices.pairCode')}
              </Button>
              <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => setRegistering(true)}>
                {t('devices.manualToken')}
              </Button>
            </div>
          }
        />
        {devices.isLoading ? (
          <div className="flex justify-center p-6">
            <Spinner />
          </div>
        ) : (devices.data ?? []).length === 0 ? (
          <p className="p-4 text-sm text-muted">{rich('devices.empty', { command: <code className="font-mono text-xs">hive5-core pair --server {platform.absoluteUrl('/')}</code> })}</p>
        ) : (
          <ul className="divide-y divide-border">
            {(devices.data ?? []).map((d) => {
              const mine = d.ownerId === user.id;
              const here = localDevice.data?.deviceId === d.id;
              return (
                <li key={d.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <span className="relative">
                    <Laptop className="size-5 text-muted" />
                    <StatusDot status={d.online ? 'online' : 'offline'} className="absolute -right-1 -bottom-1" />
                  </span>
                  {/* at least 12rem wide: on a phone the actions wrap below instead of squeezing the switches */}
                  <div className="min-w-48 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {d.name}
                      <Badge tone={d.online ? 'success' : 'neutral'}>{d.online ? 'Online' : 'Offline'}</Badge>
                      {here && <Badge tone="accent">{t('devices.thisDevice')}</Badge>}
                      {!mine && <Badge>{d.ownerName ? t('devices.sharedBy', { name: d.ownerName }) : t('devices.shared')}</Badge>}
                      {mine && d.myDevice === false && <Badge tone="warning">{t('devices.notMyDevice')}</Badge>}
                    </p>
                    <p className="truncate text-xs text-muted">
                      {[d.os || null, d.runnerVersion ? t('devices.runner', { version: d.runnerVersion }) : null, t('devices.lastOnline', { when: ago(d.lastSeenAt) })].filter(Boolean).join(' · ')}
                    </p>
                    {mine && d.sharedWith.length > 0 && <p className="truncate text-xs text-muted">{t('devices.sharedWith', { names: d.sharedWith.map(memberName).join(', ') })}</p>}
                    <DeviceSandboxSummary device={d} mine={mine} />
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
                  {mine && (
                    <Button size="icon-sm" variant="ghost" aria-label={t('devices.share')} onClick={() => setSharing(d)}>
                      <Share2 className="size-4" />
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
      </Card>
      {registering && <RegisterDialog onClose={() => setRegistering(false)} />}
      {sharing && <ShareDialog device={(devices.data ?? []).find((d) => d.id === sharing.id) ?? sharing} onClose={() => setSharing(null)} />}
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

/** Confirm a pairing requested by a headless runner (or another app instance). */
function ApprovePairingDialog({ code, requireRetype, onClose }: { code: string; requireRetype: boolean; onClose: () => void }) {
  const { user } = useSession();
  const pairing = usePairing(code);
  const decide = useDecidePairing();
  const [name, setName] = useState('');
  const [typed, setTyped] = useState('');
  const [myDevice, setMyDevice] = useState(false);
  useEffect(() => {
    if (pairing.data) setName(pairing.data.name);
  }, [pairing.data]);
  const p = pairing.data;
  const pending = p?.status === 'pending';
  // a link can come from anyone: the code must be the one shown on the device in front of you
  const codeOk = !requireRetype || formatUserCode(typed) === p?.userCode;
  const act = (approve: boolean) =>
    decide.mutate(
      { userCode: code, approve, useAsMyDevice: approve && myDevice, ...(approve && name.trim() && name.trim() !== p?.name ? { name: name.trim() } : {}) },
      {
        onSuccess: () => {
          toast.success(approve ? t('approve.paired') : t('approve.rejected'));
          onClose();
        },
        onError: (err) => toast.error(t('decisionFailed'), { description: (err as Error).message }),
      },
    );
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
        <p className="text-sm text-danger">{(pairing.error as Error | null)?.message ?? t('approve.notFound')}</p>
      ) : !pending ? (
        <p className="text-sm text-muted">{p.status === 'expired' ? t('approve.expired') : t('approve.decided')}</p>
      ) : (
        <div className="space-y-3 text-sm">
          <p>
            {rich('approve.wants', {
              name: <span className="font-medium">{p.name}</span>,
              details: p.os ? ` (${p.os}${p.runnerVersion ? `, hive5-core ${p.runnerVersion}` : ''})` : '',
              email: <span className="font-medium">{user.email}</span>,
            })}
          </p>
          <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-xs">
            <p className="font-medium text-fg">{t('approve.warning')}</p>
            <p className="mt-1 text-muted">
              {rich('approve.from', {
                ip: <span className="font-mono">{p.requesterIp ?? t('approve.unknownIp')}</span>,
                when: p.createdAt ? `, ${formatDateParts(p.createdAt, { dateStyle: 'short', timeStyle: 'medium' })}` : '',
                agent: p.requesterAgent ? ` (${p.requesterAgent})` : '',
              })}
            </p>
          </div>
          {requireRetype ? (
            <Field label={t('approve.retype')} help={t('approve.retypeHelp')}>
              {(fp) => <Input {...fp} value={typed} onChange={(e) => setTyped(formatUserCode(e.target.value))} placeholder="KQ7M-4XPD" className="font-mono tracking-widest" data-autofocus />}
            </Field>
          ) : (
            <p className="text-center font-mono text-xl font-semibold tracking-widest">{p.userCode}</p>
          )}
          <p className="text-xs text-muted">{t('approve.check')}</p>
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

function ShareDialog({ device, onClose }: { device: Device; onClose: () => void }) {
  const { user } = useSession();
  const members = useMembers();
  const share = useShareDevice();
  const others = (members.data?.members ?? []).filter((m) => m.userId !== user.id);
  return (
    <Dialog open onClose={onClose} title={t('share.title', { name: device.name })} description={t('share.description')}>
      {members.isLoading ? (
        <Spinner />
      ) : others.length === 0 ? (
        <p className="text-sm text-muted">{t('share.nobody')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {others.map((m) => {
            const shared = device.sharedWith.includes(m.userId);
            return (
              <li key={m.userId} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{m.user.name}</p>
                  <p className="truncate text-xs text-muted">{m.user.email}</p>
                </div>
                <Button
                  size="sm"
                  variant={shared ? 'outline' : 'primary'}
                  loading={share.isPending && share.variables?.userId === m.userId}
                  onClick={() => share.mutate({ id: device.id, userId: m.userId, share: !shared }, { onError: (err) => toast.error(t('changeFailed'), { description: (err as Error).message }) })}
                >
                  {shared ? t('share.revoke') : t('share.share')}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}
