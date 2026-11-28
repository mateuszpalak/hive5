import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { BellRing, MonitorSmartphone, Play, Volume1, Volume2, VolumeX } from 'lucide-react';
import type { NotificationSoundSettings, UserSettings } from '@hive/contracts';
import { MIN_GAP_MS, SOUND_TOGGLE, soundPrefs } from '@/lib/notification-sound';
import { previewSound, type SoundEvent } from '@/lib/sounds';
import { platform } from '@/platform';
import { Badge, Button, Card, CardHeader, cn, Switch, toast } from '@/ui';
import { useSession } from './session';

type Permission = 'granted' | 'denied' | 'default' | 'unsupported' | 'native';

function browserPermission(): Permission {
  if (platform.isNative) return 'native';
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

const PERMISSION_BADGE: Record<Permission, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  granted: { label: 'Włączone', tone: 'success' },
  default: { label: 'Nie zapytano', tone: 'warning' },
  denied: { label: 'Zablokowane', tone: 'danger' },
  unsupported: { label: 'Niedostępne', tone: 'neutral' },
  native: { label: 'Aplikacja', tone: 'success' },
};

type NotificationPrefs = NonNullable<UserSettings['notifications']>;

const KINDS: { id: keyof NotificationPrefs; label: string; description: string }[] = [
  { id: 'mentions', label: 'Wzmianki', description: 'Ktoś oznaczył Cię w kanale lub wątku (@Ty).' },
  { id: 'dms', label: 'Wiadomości prywatne', description: 'Nowe wiadomości w rozmowach z osobami i agentami.' },
  { id: 'approvals', label: 'Akceptacje', description: 'Bramki workflow i prośby agentów, które czekają na Twoją decyzję.' },
];

/** Ustawienia → Powiadomienia: what notifies me (server-side) and native notifications on this device. */
export function NotificationKindsCard() {
  const { settings, updateSettings } = useSession();
  const prefs = settings.notifications ?? {};
  const set = (id: keyof NotificationPrefs, on: boolean) =>
    void updateSettings({ notifications: { ...prefs, [id]: on } }).catch((err: unknown) =>
      toast.error('Nie udało się zapisać ustawienia', { description: err instanceof Error ? err.message : String(err) }),
    );
  return (
    <Card>
      <CardHeader
        title="Co ma mnie powiadamiać"
        description="Hive5 domyślnie jest cichy: powiadamia o wzmiankach, wiadomościach prywatnych, odpowiedziach w obserwowanych wątkach i kanałach ustawionych na „Wszystkie wiadomości”."
      />
      <ul className="divide-y divide-border">
        {KINDS.map((k) => (
          <li key={k.id} className="flex items-start gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{k.label}</p>
              <p className="text-sm text-muted">{k.description}</p>
            </div>
            <Switch checked={prefs[k.id] !== false} label={`${k.label}: ${prefs[k.id] !== false ? 'wyłącz' : 'włącz'}`} onChange={(on) => set(k.id, on)} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** W6: one row per event sound, in the order they matter (what waits for me first, my own tick last) */
const SOUND_ROWS: { event: SoundEvent; label: string; sound: string; description: string }[] = [
  { event: 'mention', label: 'Wzmianki', sound: 'bzz z dzwoneczkiem', description: 'Ktoś oznaczył Cię (@Ty) w kanale lub wątku.' },
  { event: 'dm', label: 'Wiadomości prywatne', sound: 'miękkie bzz', description: 'Ktoś pisze do Ciebie albo agent odpowiada w Twojej rozmowie.' },
  { event: 'decision', label: 'Decyzje', sound: 'podwójne bzz', description: 'Bramka workflow, zgoda na narzędzie agenta, prośba o przejęcie pracy.' },
  { event: 'approved', label: 'Zgoda udzielona', sound: 'jasny dzwonek', description: 'Prośba Twojego agenta została zatwierdzona.' },
  { event: 'runDone', label: 'Agent skończył', sound: 'kropla miodu', description: 'Przebieg, który uruchomiłeś, zakończył się powodzeniem.' },
  { event: 'error', label: 'Błąd agenta', sound: 'niskie bzz', description: 'Przebieg, który uruchomiłeś, się nie udał.' },
  { event: 'handoff', label: 'Przejęcie pracy', sound: 'dwa tony', description: 'Ktoś przyjął pracę, którą mu zleciłeś.' },
  { event: 'sent', label: 'Wysłana wiadomość', sound: 'tyk', description: 'Ciche tyknięcie po wysłaniu wiadomości, tylko w tym oknie.' },
];

const VOLUME_SAVE_DELAY_MS = 400;

/** Ustawienia → Powiadomienia → Dźwięki (PLQ-411, W6): eight synthesized event sounds, per user (server settings). */
export function NotificationSoundCard() {
  const { settings, updateSettings } = useSession();
  const prefs = soundPrefs(settings);
  const [volume, setVolume] = useState(prefs.volume);
  const [playing, setPlaying] = useState<SoundEvent | null>(null);
  const [blocked, setBlocked] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // a delayed volume save must not undo a switch flipped in the meantime
  const latest = useRef(settings.notificationSound);
  latest.current = settings.notificationSound;
  useEffect(() => setVolume(prefs.volume), [prefs.volume]);
  useEffect(() => () => void (saveTimer.current && clearTimeout(saveTimer.current)), []);

  const save = (patch: NotificationSoundSettings) =>
    void updateSettings({ notificationSound: { ...latest.current, ...patch } }).catch((err: unknown) =>
      toast.error('Nie udało się zapisać ustawienia', { description: err instanceof Error ? err.message : String(err) }),
    );
  const changeVolume = (v: number) => {
    setVolume(v);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => save({ volume: v }), VOLUME_SAVE_DELAY_MS);
  };
  const preview = async (event: SoundEvent) => {
    setPlaying(event);
    try {
      setBlocked(!(await previewSound(event, volume)));
    } finally {
      setTimeout(() => setPlaying((p) => (p === event ? null : p)), 700);
    }
  };

  const off = !prefs.enabled;
  const percent = Math.round(volume * 100);
  const VolumeIcon = volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;
  return (
    <Card>
      <CardHeader
        title="Dźwięki"
        description={`Krótkie, ciche dźwięki ula przy ważnych sprawach. Milczą, gdy masz daną rzecz przed oczami, i grają najwyżej raz na ${MIN_GAP_MS / 1000} sekundy.`}
        actions={<Switch checked={prefs.enabled} label={prefs.enabled ? 'Wyłącz dźwięki' : 'Włącz dźwięki'} onChange={(on) => save({ enabled: on })} />}
      />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-b border-border px-4 py-3">
        <label htmlFor="notification-volume" className="text-sm font-medium">
          Głośność
        </label>
        <div className="flex min-w-[12rem] flex-1 items-center gap-3">
          <VolumeIcon aria-hidden className="size-4 shrink-0 text-muted" />
          <input
            id="notification-volume"
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={volume}
            disabled={off}
            aria-valuetext={`${percent}%`}
            onChange={(e) => changeVolume(Number(e.target.value))}
            style={{ '--fill': `${percent}%` } as CSSProperties}
            className="range-honey min-w-0 flex-1"
          />
          <span className="w-10 text-right text-sm tabular-nums text-muted">{percent}%</span>
        </div>
        {blocked && <p className="basis-full text-sm text-muted">Ta przeglądarka nie odtwarza dźwięku — sprawdź, czy karta Hive5 nie jest wyciszona.</p>}
      </div>
      <ul className="divide-y divide-border" aria-label="Kiedy gra dźwięk">
        {SOUND_ROWS.map((row) => {
          const key = SOUND_TOGGLE[row.event];
          return (
            <li key={row.event} className={cn('flex items-center gap-3 px-4 py-3', off && 'opacity-60')}>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Odsłuchaj: ${row.label} (${row.sound})`}
                title={`Odsłuchaj: ${row.sound}`}
                disabled={volume === 0}
                loading={playing === row.event}
                onClick={() => void preview(row.event)}
              >
                <Play className="size-3.5" />
              </Button>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">
                  {row.label} <span className="font-normal text-muted">· {row.sound}</span>
                </p>
                <p className="text-sm text-muted">{row.description}</p>
              </div>
              <Switch checked={prefs[key]} disabled={off} label={`Dźwięk — ${row.label}: ${prefs[key] ? 'wyłącz' : 'włącz'}`} onChange={(on) => save({ [key]: on })} />
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

export function DeviceNotificationsCard() {
  const [permission, setPermission] = useState<Permission>(browserPermission);
  const [testing, setTesting] = useState(false);
  useEffect(() => {
    const refresh = () => setPermission(browserPermission());
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);
  const badge = PERMISSION_BADGE[permission];

  const request = async () => {
    if (typeof Notification === 'undefined') return;
    setPermission(await Notification.requestPermission());
  };
  const test = async () => {
    setTesting(true);
    try {
      await platform.notify({ title: 'Hive5', body: 'Tak będą wyglądać powiadomienia na tym urządzeniu.' });
      setPermission(browserPermission());
    } finally {
      setTesting(false);
    }
  };

  return (
    <Card>
      <CardHeader
        title="Na tym urządzeniu"
        description="Powiadomienia systemowe pojawiają się, gdy okno Hive5 nie jest aktywne."
        actions={<Badge tone={badge.tone}>{badge.label}</Badge>}
      />
      <div className="space-y-4 p-4">
        {permission === 'denied' && (
          <p className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
            Przeglądarka blokuje powiadomienia dla Hive5. Zmień to w ustawieniach witryny (ikona kłódki obok adresu), a potem wróć tutaj.
          </p>
        )}
        {permission === 'unsupported' && <p className="text-sm text-muted">Ta przeglądarka nie obsługuje powiadomień systemowych.</p>}
        <div className="flex flex-wrap gap-2">
          {permission === 'default' && (
            <Button variant="primary" icon={<BellRing className="size-4" />} onClick={() => void request()}>
              Zezwól na powiadomienia
            </Button>
          )}
          {(permission === 'granted' || permission === 'native') && (
            <Button variant="outline" icon={<BellRing className="size-4" />} loading={testing} onClick={() => void test()}>
              Wyślij powiadomienie testowe
            </Button>
          )}
        </div>
        <div className="flex items-start gap-3 rounded-lg bg-surface-2 px-3 py-2.5">
          <MonitorSmartphone className="mt-0.5 size-4 shrink-0 text-muted" />
          <p className="text-sm text-muted">
            Gdy korzystasz z Hive5 na innym urządzeniu, powiadomienia systemowe na pozostałych są wstrzymane, żeby nie dzwoniło wszystko naraz. Dymki w aplikacji nadal się pojawiają.
          </p>
        </div>
      </div>
    </Card>
  );
}
