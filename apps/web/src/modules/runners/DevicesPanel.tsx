import { useState } from 'react';
import { Copy, Laptop, Plus, Share2, Trash2 } from 'lucide-react';
import type { Device } from '@hive/contracts';
import { platform, useSession } from '@/shell';
import { Badge, Button, Card, CardHeader, ConfirmDialog, Dialog, Field, Input, Select, Spinner, StatusDot, toast } from '@/ui';
import { detectOs, useDevices, useMembers, useRegisterDevice, useRevokeDevice, useShareDevice } from './api';

const ago = (iso: string | null) => (iso ? new Date(iso).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' }) : 'nigdy');

/** Ustawienia → Urządzenia: devices that can run agents locally (PLAN §4a). */
export function DevicesPanel() {
  const { user } = useSession();
  const devices = useDevices();
  const [registering, setRegistering] = useState(false);
  const [sharing, setSharing] = useState<Device | null>(null);
  const [revoking, setRevoking] = useState<Device | null>(null);
  const revoke = useRevokeDevice();

  return (
    <Card>
      <CardHeader
        title="Urządzenia"
        description="Komputery, na których agenci mogą działać lokalnie (Twoje repozytoria, Twoje logowanie Claude). Wybierz „Moje urządzenie” jako runner agenta, kroku workflow lub rozmowy."
        actions={
          <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setRegistering(true)}>
            Dodaj urządzenie
          </Button>
        }
      />
      {devices.isLoading ? (
        <div className="flex justify-center p-6">
          <Spinner />
        </div>
      ) : (devices.data ?? []).length === 0 ? (
        <p className="p-4 text-sm text-muted">Brak urządzeń. Gdy urządzenie jest offline, przebieg czeka na nie — możesz go też przenieść na serwer.</p>
      ) : (
        <ul className="divide-y divide-border">
          {(devices.data ?? []).map((d) => {
            const mine = d.ownerId === user.id;
            return (
              <li key={d.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <span className="relative">
                  <Laptop className="size-5 text-muted" />
                  <StatusDot status={d.online ? 'online' : 'offline'} className="absolute -right-1 -bottom-1" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {d.name}
                    <Badge tone={d.online ? 'success' : 'neutral'}>{d.online ? 'Online' : 'Offline'}</Badge>
                    {!mine && <Badge tone="info">{d.ownerName ? `Udostępnione przez ${d.ownerName}` : 'Udostępnione'}</Badge>}
                  </p>
                  <p className="truncate text-xs text-muted">
                    {[d.os || null, d.runnerVersion ? `runner ${d.runnerVersion}` : null, `ostatnio online: ${ago(d.lastSeenAt)}`, mine && d.sharedWith.length ? `udostępnione ${d.sharedWith.length} os.` : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                {mine && (
                  <Button size="icon-sm" variant="ghost" aria-label="Udostępnij" onClick={() => setSharing(d)}>
                    <Share2 className="size-4" />
                  </Button>
                )}
                <Button size="icon-sm" variant="ghost" aria-label="Usuń urządzenie" onClick={() => setRevoking(d)}>
                  <Trash2 className="size-4" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {registering && <RegisterDialog onClose={() => setRegistering(false)} />}
      {sharing && <ShareDialog device={sharing} onClose={() => setSharing(null)} />}
      <ConfirmDialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        onConfirm={() =>
          revoking &&
          revoke.mutate(revoking.id, {
            onSuccess: () => {
              toast.success('Usunięto urządzenie');
              setRevoking(null);
            },
            onError: (err) => toast.error('Nie udało się usunąć', { description: (err as Error).message }),
          })
        }
        loading={revoke.isPending}
        danger
        title={`Usunąć urządzenie „${revoking?.name ?? ''}”?`}
        description="Token urządzenia przestanie działać, a połączenie zostanie zamknięte. Przebiegi czekające na to urządzenie możesz przenieść na serwer."
        confirmLabel="Usuń"
      />
    </Card>
  );
}

function RegisterDialog({ onClose }: { onClose: () => void }) {
  const register = useRegisterDevice();
  const [name, setName] = useState(platform.kind === 'desktop' ? 'Ten komputer' : '');
  const [os, setOs] = useState(detectOs());
  const [token, setToken] = useState<string | null>(null);
  const serverUrl = platform.serverUrl() || window.location.origin;

  if (token) {
    return (
      <Dialog
        open
        onClose={onClose}
        title="Urządzenie dodane"
        description="Skopiuj token teraz — nie zobaczysz go ponownie."
        footer={
          <Button variant="primary" onClick={onClose}>
            Gotowe
          </Button>
        }
      >
        <div className="space-y-3 text-sm">
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded bg-surface-2 px-2 py-1.5 font-mono text-xs">{token}</code>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Kopiuj token"
              onClick={() =>
                void navigator.clipboard
                  .writeText(token)
                  .then(() => toast.success('Skopiowano token'))
                  .catch(() => toast.error('Nie udało się skopiować'))
              }
            >
              <Copy className="size-4" />
            </Button>
          </div>
          <p className="text-muted">
            Runner urządzenia łączy się z <code className="font-mono text-xs">{serverUrl.replace(/^http/, 'ws')}/ws/runner</code> z nagłówkiem{' '}
            <code className="font-mono text-xs">Authorization: Bearer &lt;token&gt;</code>. Runner wbudowany w aplikację desktop pojawi się w kolejnej wersji.
          </p>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="Dodaj urządzenie"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button
            variant="primary"
            loading={register.isPending}
            disabled={!name.trim()}
            onClick={() =>
              register.mutate(
                { name: name.trim(), os },
                { onSuccess: (res) => setToken(res.token), onError: (err) => toast.error('Nie udało się dodać urządzenia', { description: (err as Error).message }) },
              )
            }
          >
            Dodaj
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Nazwa">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder="np. MacBook Ali" data-autofocus />}</Field>
        <Field label="System">
          {(p) => (
            <Select {...p} value={os} onChange={(e) => setOs(e.target.value)}>
              <option value="">—</option>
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
    <Dialog open onClose={onClose} title={`Udostępnij „${device.name}”`} description="Wybrane osoby (i agenci działający w ich imieniu) mogą uruchamiać przebiegi na tym urządzeniu.">
      {members.isLoading ? (
        <Spinner />
      ) : others.length === 0 ? (
        <p className="text-sm text-muted">Brak innych osób w organizacji.</p>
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
                  onClick={() => share.mutate({ id: device.id, userId: m.userId, share: !shared }, { onError: (err) => toast.error('Nie udało się zmienić', { description: (err as Error).message }) })}
                >
                  {shared ? 'Cofnij' : 'Udostępnij'}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}
