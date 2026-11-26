import { useEffect, useState } from 'react';
import { BellRing, MonitorSmartphone } from 'lucide-react';
import type { UserSettings } from '@hive/contracts';
import { platform } from '@/platform';
import { Badge, Button, Card, CardHeader, Switch, toast } from '@/ui';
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
