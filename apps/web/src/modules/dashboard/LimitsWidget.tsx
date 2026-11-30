import { Link, useRouter } from '@tanstack/react-router';
import { Gauge, Users } from 'lucide-react';
import type { DashboardData, ProviderLimits } from '@hive/contracts';
import { Button, Card, CardHeader, EmptyState, LimitMeter } from '@/ui';
import { relativeTime } from './inbox-logic';

/** Polish plural of "person shares": "1 osoba udostępnia", "3 osoby udostępniają", "5 osób udostępnia" */
function sharers(n: number): string {
  if (n === 1) return 'osoba udostępnia';
  const d = n % 10;
  const dd = n % 100;
  return d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? 'osoby udostępniają' : 'osób udostępnia';
}

/**
 * "My Claude limits": each usage window (5 h session, weekly …) as a bar of what is still left,
 * coloured by `limitLevel` (> 50 % green, 20–50 % amber, < 20 % red) with text + icon alongside.
 */
export function LimitsWidget({ limits, team, now }: { limits: ProviderLimits | null; team: DashboardData['teamLimits']; now?: number }) {
  const router = useRouter();
  const windows = limits?.windows ?? [];
  return (
    <Card>
      <CardHeader
        title="Moje limity Claude"
        actions={
          <Link to="/team">
            <Button size="sm" variant="ghost" icon={<Users className="size-4" />}>
              Limity zespołu
            </Button>
          </Link>
        }
      />
      {windows.length === 0 ? (
        <EmptyState
          size="sm"
          icon={<Gauge />}
          title="Limity nieznane"
          description="Po połączeniu konta w Ustawienia → Konta AI zobaczysz tu, ile limitu Ci zostało i kiedy się odnowi."
          action={
            <Button size="sm" variant="secondary" onClick={() => router.history.push('/settings?tab=ai-accounts')}>
              Połącz konto Claude
            </Button>
          }
        />
      ) : (
        <div className="space-y-4 p-4">
          {windows.map((w) => (
            <LimitMeter key={w.id} label={w.label} usedPercent={w.usedPercent} resetsAt={w.resetsAt} {...(now !== undefined ? { now } : {})} />
          ))}
        </div>
      )}
      {(limits?.stale || (team && team.visible > 0)) && (
        <div className="space-y-1 border-t border-border px-4 py-3 text-xs text-muted">
          {limits?.stale && <p>Dane mogą być nieaktualne: ostatnio odczytane {relativeTime(limits.fetchedAt, now)}.</p>}
          {team && team.visible > 0 && (
            <p className="tabular-nums">
              {team.visible} {sharers(team.visible)} Ci limity{team.available !== null ? `, najwięcej wolnego: ${team.available}%` : ''}.
            </p>
          )}
        </div>
      )}
    </Card>
  );
}
