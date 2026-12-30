import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { BellRing, MonitorSmartphone, Play, Volume1, Volume2, VolumeX } from 'lucide-react';
import { NOTIFICATION_SOUND_DEFAULTS, type NotificationSoundSettings, type UserSettings } from '@hive/contracts';
import { MIN_GAP_MS, SOUND_TOGGLE, soundPrefs, type SoundPrefs } from '@/lib/notification-sound';
import { previewSound, type SoundEvent } from '@/lib/sounds';
import { useSplashSound } from '@/lib/splash-sound';
import { platform } from '@/platform';
import { Badge, Button, Disclosure, ListGroup, ListSection, SettingRow, Switch, toast } from '@/ui';
import { useSession } from './session';
import { settingsMessages } from './settings.messages';

type Permission = 'granted' | 'denied' | 'default' | 'unsupported' | 'native';

function browserPermission(): Permission {
  if (platform.isNative) return 'native';
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

const PERMISSION_TONE: Record<Permission, 'success' | 'warning' | 'danger' | 'neutral'> = {
  granted: 'success',
  default: 'warning',
  denied: 'danger',
  unsupported: 'neutral',
  native: 'success',
};

type NotificationPrefs = NonNullable<UserSettings['notifications']>;

export const NOTIFICATION_KINDS: readonly (keyof NotificationPrefs)[] = ['mentions', 'dms', 'approvals'];

export function NotificationKindsCard() {
  const { settings, updateSettings } = useSession();
  const { t } = settingsMessages.useT();
  const prefs = settings.notifications ?? {};
  const set = (id: keyof NotificationPrefs, on: boolean) =>
    void updateSettings({ notifications: { ...prefs, [id]: on } }).catch((err: unknown) => toast.error(t('saveFailed'), { description: err instanceof Error ? err.message : String(err) }));
  return (
    <ListSection title={t('notif.kinds.title')} description={t('notif.kinds.description')}>
      <ListGroup aria-label={t('notif.kinds.title')}>
        {NOTIFICATION_KINDS.map((k) => (
          <SettingRow
            key={k}
            inline
            title={t(`notif.kind.${k}`)}
            description={t(`notif.kind.${k}.description`)}
            control={
              <Switch checked={prefs[k] !== false} label={t('notif.toggle', { label: t(`notif.kind.${k}`), action: prefs[k] !== false ? t('turnOff') : t('turnOn') })} onChange={(on) => set(k, on)} />
            }
          />
        ))}
      </ListGroup>
    </ListSection>
  );
}

const SOUND_ROWS = ['mention', 'dm', 'decision', 'approved', 'runDone', 'error', 'handoff', 'sent'] as const satisfies readonly SoundEvent[];

function soundChanges(prefs: SoundPrefs): string {
  const { t } = settingsMessages;
  const changed = SOUND_ROWS.filter((event) => prefs[SOUND_TOGGLE[event]] !== NOTIFICATION_SOUND_DEFAULTS[SOUND_TOGGLE[event]]);
  const labels = (on: boolean) => changed.filter((event) => prefs[SOUND_TOGGLE[event]] === on).map((event) => t(`sound.${event}.label`));
  const on = labels(true);
  const off = labels(false);
  const parts = [off.length ? t('sound.changedOff', { list: off.join(', ') }) : null, on.length ? t('sound.changedOn', { list: on.join(', ') }) : null].filter((part) => part !== null);
  return parts.length ? parts.join(' · ') : t('sound.asDefault');
}

const VOLUME_SAVE_DELAY_MS = 400;

export function NotificationSoundCard() {
  const { settings, updateSettings } = useSession();
  const { t } = settingsMessages.useT();
  const prefs = soundPrefs(settings);
  const [volume, setVolume] = useState(prefs.volume);
  const [playing, setPlaying] = useState<SoundEvent | null>(null);
  const [blocked, setBlocked] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [splashSound, setSplashSound] = useSplashSound();
  const latest = useRef(settings.notificationSound);
  latest.current = settings.notificationSound;
  useEffect(() => setVolume(prefs.volume), [prefs.volume]);
  useEffect(() => () => void (saveTimer.current && clearTimeout(saveTimer.current)), []);

  const save = (patch: NotificationSoundSettings) =>
    void updateSettings({ notificationSound: { ...latest.current, ...patch } }).catch((err: unknown) =>
      toast.error(t('saveFailed'), { description: err instanceof Error ? err.message : String(err) }),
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
    <ListSection
      title={t('sound.title')}
      description={t('sound.description', { seconds: MIN_GAP_MS / 1000 })}
      actions={<Switch checked={prefs.enabled} label={prefs.enabled ? t('sound.disable') : t('sound.enable')} onChange={(on) => save({ enabled: on })} />}
    >
      <ListGroup aria-label={t('sound.title')}>
        <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
          <label htmlFor="notification-volume" className="text-sm font-medium">
            {t('sound.volume')}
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
            <span className="w-10 text-right text-sm text-muted tabular-nums">{percent}%</span>
          </div>
          {blocked && <p className="basis-full text-xs text-muted">{t('sound.blocked')}</p>}
        </li>
      </ListGroup>
      <Disclosure title={t('sound.customize')} summary={<span className="block first-letter:uppercase">{soundChanges(prefs)}</span>}>
        <ListGroup aria-label={t('sound.when')}>
          {SOUND_ROWS.map((event) => {
            const key = SOUND_TOGGLE[event];
            const row = { label: t(`sound.${event}.label`), sound: t(`sound.${event}.sound`), description: t(`sound.${event}.description`) };
            return (
              <SettingRow
                key={event}
                inline
                dimmed={off}
                leading={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('sound.previewLabel', { label: row.label, sound: row.sound })}
                    title={t('sound.previewTitle', { sound: row.sound })}
                    disabled={volume === 0}
                    loading={playing === event}
                    onClick={() => void preview(event)}
                  >
                    <Play className="size-3.5" />
                  </Button>
                }
                title={
                  <>
                    {row.label} <span className="font-normal text-muted">· {row.sound}</span>
                  </>
                }
                description={row.description}
                control={
                  <Switch checked={prefs[key]} disabled={off} label={t('sound.toggle', { label: row.label, action: prefs[key] ? t('turnOff') : t('turnOn') })} onChange={(on) => save({ [key]: on })} />
                }
              />
            );
          })}
        </ListGroup>
      </Disclosure>
      {platform.kind === 'desktop' && (
        <ListGroup>
          <SettingRow
            inline
            title={t('sound.splash')}
            description={t('sound.splashBody')}
            control={<Switch checked={splashSound} label={t('sound.splashToggle', { action: splashSound ? t('turnOff') : t('turnOn') })} onChange={setSplashSound} />}
          />
        </ListGroup>
      )}
    </ListSection>
  );
}

export function DeviceNotificationsCard() {
  const [permission, setPermission] = useState<Permission>(browserPermission);
  const [testing, setTesting] = useState(false);
  const { t } = settingsMessages.useT();
  useEffect(() => {
    const refresh = () => setPermission(browserPermission());
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);

  const request = async () => {
    if (typeof Notification === 'undefined') return;
    setPermission(await Notification.requestPermission());
  };
  const test = async () => {
    setTesting(true);
    try {
      await platform.notify({ title: 'Hive5', body: t('device.testBody') });
      setPermission(browserPermission());
    } finally {
      setTesting(false);
    }
  };

  return (
    <ListSection
      title={t('device.title')}
      description={t('device.description')}
      actions={
        <>
          <Badge tone={PERMISSION_TONE[permission]}>{t(`notif.perm.${permission}`)}</Badge>
          {permission === 'default' && (
            <Button variant="primary" icon={<BellRing className="size-4" />} onClick={() => void request()}>
              {t('device.allow')}
            </Button>
          )}
          {(permission === 'granted' || permission === 'native') && (
            <Button variant="outline" icon={<BellRing className="size-4" />} loading={testing} onClick={() => void test()}>
              {t('device.test')}
            </Button>
          )}
        </>
      }
    >
      {permission === 'denied' && <p className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-pretty text-danger">{t('device.denied')}</p>}
      {permission === 'unsupported' && <p className="text-sm text-muted">{t('device.unsupported')}</p>}
      <div className="flex items-start gap-3 rounded-xl bg-fill px-4 py-3">
        <MonitorSmartphone className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
        <p className="text-sm text-pretty text-muted">{t('device.otherDevice')}</p>
      </div>
    </ListSection>
  );
}
