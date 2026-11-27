import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, KeyRound, Laptop, Plus, Share2, Trash2 } from 'lucide-react';
import type { Device } from '@hive/contracts';
import { platform, useSession } from '@/shell';
import { Badge, Button, Card, CardHeader, ConfirmDialog, Dialog, Field, Input, Select, Spinner, StatusDot, Switch, toast } from '@/ui';
import { detectOs, useDecidePairing, useDevices, useMembers, usePairing, useRegisterDevice, useRevokeDevice, useSetHerdr, useSetMyDevice, useShareDevice } from './api';
import { formatUserCode, pairCodeFromUrl } from './pairing';
import { ThisDeviceCard } from './ThisDevice';

const ago = (iso: string | null) => (iso ? new Date(iso).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' }) : 'nigdy');

/** Ustawienia → Urządzenia: devices that can run agents locally (PLAN §4a, §4b). */
export function DevicesPanel() {
  const { user } = useSession();
  const devices = useDevices();
  const members = useMembers();
  const [registering, setRegistering] = useState(false);
  const [sharing, setSharing] = useState<Device | null>(null);
  const [revoking, setRevoking] = useState<Device | null>(null);
  // headless runners: `hive-core pair` prints a link with ?pair=CODE
  const [pairCode, setPairCode] = useState<string | null>(() => pairCodeFromUrl(window.location.search));
  /** the code came from a link (not typed): the user must retype what the device shows */
  const [codeFromLink, setCodeFromLink] = useState(() => pairCodeFromUrl(window.location.search) !== null);
  const [enteringCode, setEnteringCode] = useState(false);
  const setMyDevice = useSetMyDevice();
  const revoke = useRevokeDevice();
  const localDevice = useQuery({ queryKey: ['runners', 'local', 'binding'], queryFn: () => platform.localDevice(), enabled: platform.kind === 'desktop', staleTime: 30_000 });
  const memberName = (id: string) => members.data?.members.find((m) => m.userId === id)?.user.name ?? 'ktoś';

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
          title="Urządzenia"
          description="Komputery, na których agenci mogą działać lokalnie (Twoje repozytoria, Twoje logowanie Claude). Wybierz „Moje urządzenie” jako runner agenta, kroku workflow lub rozmowy."
          actions={
            <div className="flex gap-2">
              <Button size="sm" variant="outline" icon={<KeyRound className="size-4" />} onClick={() => setEnteringCode(true)}>
                Sparuj kodem
              </Button>
              <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => setRegistering(true)}>
                Token ręcznie
              </Button>
            </div>
          }
        />
        {devices.isLoading ? (
          <div className="flex justify-center p-6">
            <Spinner />
          </div>
        ) : (devices.data ?? []).length === 0 ? (
          <p className="p-4 text-sm text-muted">
            Brak urządzeń. W aplikacji desktop Hive5 użyj „Sparuj to urządzenie”; na serwerze bez okna uruchom <code className="font-mono text-xs">hive-core pair --server {platform.absoluteUrl('/')}</code> i wpisz kod tutaj.
          </p>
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
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {d.name}
                      <Badge tone={d.online ? 'success' : 'neutral'}>{d.online ? 'Online' : 'Offline'}</Badge>
                      {here && <Badge tone="accent">To urządzenie</Badge>}
                      {!mine && <Badge>{d.ownerName ? `Udostępnione przez ${d.ownerName}` : 'Udostępnione'}</Badge>}
                      {mine && d.myDevice === false && <Badge tone="warning">Nie jest „Moim urządzeniem”</Badge>}
                    </p>
                    <p className="truncate text-xs text-muted">
                      {[d.os || null, d.runnerVersion ? `runner ${d.runnerVersion}` : null, `ostatnio online: ${ago(d.lastSeenAt)}`].filter(Boolean).join(' · ')}
                    </p>
                    {mine && d.sharedWith.length > 0 && <p className="truncate text-xs text-muted">Udostępnione: {d.sharedWith.map(memberName).join(', ')}</p>}
                    {mine && <HerdrToggles device={d} />}
                  </div>
                  {mine && (
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={setMyDevice.isPending && setMyDevice.variables?.id === d.id}
                      onClick={() =>
                        setMyDevice.mutate(
                          { id: d.id, myDevice: d.myDevice === false },
                          { onError: (err) => toast.error('Nie udało się zapisać', { description: (err as Error).message }) },
                        )
                      }
                    >
                      {d.myDevice === false ? 'Używaj jako „Moje urządzenie”' : 'Nie używaj jako „Moje urządzenie”'}
                    </Button>
                  )}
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
    </div>
  );
}

/**
 * herdr (terminal workspace for coding agents) on this device, both directions opt-in. Off means
 * nothing changes on the device; without herdr installed the switches simply have no effect.
 */
function HerdrToggles({ device }: { device: Device }) {
  const setHerdr = useSetHerdr();
  const current = device.herdr ?? { export: false, import: false };
  const save = (next: typeof current) =>
    setHerdr.mutate(
      { id: device.id, herdr: next },
      {
        onSuccess: () => toast.success(next.export || next.import ? 'Zapisano — urządzenie zastosuje to w ciągu kilku sekund' : 'Wyłączono integrację z herdr'),
        onError: (err) => toast.error('Nie udało się zapisać', { description: (err as Error).message }),
      },
    );
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs" aria-label="Integracja z herdr">
      <label className="flex items-center gap-2">
        <Switch checked={current.export} disabled={setHerdr.isPending} onChange={(v) => save({ ...current, export: v })} label="Pokaż sesje w herdr" />
        <span>
          Pokaż sesje w herdr
          <span className="block text-muted">Agenci Hive5 z tego urządzenia jako karty w herdr</span>
        </span>
      </label>
      <label className="flex items-center gap-2">
        <Switch checked={current.import} disabled={setHerdr.isPending} onChange={(v) => save({ ...current, import: v })} label="Pokaż sesje z herdr" />
        <span>
          Pokaż sesje z herdr
          <span className="block text-muted">Agenci uruchomieni w herdr widoczni na Pulpicie (tylko dla Ciebie)</span>
        </span>
      </label>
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
      title="Sparuj urządzenie kodem"
      description="Kod wyświetla `hive-core pair` na urządzeniu bez aplikacji (np. serwer CI)."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" disabled={!valid} onClick={() => onCode(code)}>
            Dalej
          </Button>
        </>
      }
    >
      <Field label="Kod parowania">{(p) => <Input {...p} value={code} onChange={(e) => setCode(formatUserCode(e.target.value))} placeholder="KQ7M-4XPD" className="font-mono tracking-widest" data-autofocus />}</Field>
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
          toast.success(approve ? 'Sparowano urządzenie' : 'Odrzucono parowanie');
          onClose();
        },
        onError: (err) => toast.error('Nie udało się zapisać decyzji', { description: (err as Error).message }),
      },
    );
  return (
    <Dialog
      open
      onClose={onClose}
      title="Parowanie urządzenia"
      footer={
        pending ? (
          <>
            <Button variant="ghost" loading={decide.isPending && decide.variables?.approve === false} onClick={() => act(false)}>
              Odrzuć
            </Button>
            <Button variant="primary" disabled={!name.trim() || !codeOk} loading={decide.isPending && decide.variables?.approve === true} onClick={() => act(true)}>
              Sparuj z moim kontem
            </Button>
          </>
        ) : (
          <Button variant="primary" onClick={onClose}>
            Zamknij
          </Button>
        )
      }
    >
      {pairing.isLoading ? (
        <Spinner />
      ) : pairing.error || !p ? (
        <p className="text-sm text-danger">{(pairing.error as Error | null)?.message ?? 'Nie znaleziono prośby o sparowanie'}</p>
      ) : !pending ? (
        <p className="text-sm text-muted">{p.status === 'expired' ? 'Kod wygasł — uruchom parowanie ponownie na urządzeniu.' : 'Ta prośba została już rozstrzygnięta.'}</p>
      ) : (
        <div className="space-y-3 text-sm">
          <p>
            Urządzenie <span className="font-medium">{p.name}</span>
            {p.os ? ` (${p.os}${p.runnerVersion ? `, hive-core ${p.runnerVersion}` : ''})` : ''} chce wykonywać przebiegi agentów jako <span className="font-medium">{user.email}</span>.
          </p>
          <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-xs">
            <p className="font-medium text-fg">Nowe urządzenie dostanie Twoje polecenia, kontekst repozytoriów i dostęp do narzędzi Hive5 w Twoim imieniu.</p>
            <p className="mt-1 text-muted">
              Prośba z adresu <span className="font-mono">{p.requesterIp ?? 'nieznany'}</span>
              {p.createdAt ? `, ${new Date(p.createdAt).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'medium' })}` : ''}
              {p.requesterAgent ? ` (${p.requesterAgent})` : ''}. Jeśli nie uruchamiasz teraz parowania na swoim komputerze — odrzuć.
            </p>
          </div>
          {requireRetype ? (
            <Field label="Przepisz kod widoczny na urządzeniu" help="Kod z linku nie wystarczy — wpisz ten, który pokazuje urządzenie przed Tobą.">
              {(fp) => <Input {...fp} value={typed} onChange={(e) => setTyped(formatUserCode(e.target.value))} placeholder="KQ7M-4XPD" className="font-mono tracking-widest" data-autofocus />}
            </Field>
          ) : (
            <p className="text-center font-mono text-xl font-semibold tracking-widest">{p.userCode}</p>
          )}
          <p className="text-xs text-muted">Sprawdź, czy kod jest taki sam jak na urządzeniu. Zatwierdzaj tylko swoje urządzenia.</p>
          <Field label="Nazwa urządzenia">{(fp) => <Input {...fp} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5" checked={myDevice} onChange={(e) => setMyDevice(e.target.checked)} />
            <span>
              To mój komputer — wysyłaj tu przebiegi z runnerem „Moje urządzenie”
              <span className="block text-xs text-muted">Bez tego urządzenie dostanie tylko przebiegi przypisane do niego wprost; zmienisz to później na liście urządzeń.</span>
            </span>
          </label>
        </div>
      )}
    </Dialog>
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
            <code className="font-mono text-xs">Authorization: Bearer &lt;token&gt;</code>, np. <code className="font-mono text-xs">hive-core runner --server {serverUrl} --device-token &lt;token&gt;</code>. Wygodniej: aplikacja desktop („Sparuj to urządzenie”) albo <code className="font-mono text-xs">hive-core pair</code>.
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
