import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FlaskConical } from 'lucide-react';
import type { FeaturePlatform, FeaturesResponse, PreviewFeatureState } from '@hive/contracts';
import { api } from '@/lib/api';
import { currentFeaturePlatform, featureKeys, useFeatures } from '@/lib/features';
import { Badge, Card, CardHeader, EmptyState, Spinner, Switch, toast } from '@/ui';
import { useSession } from './session';

const PLATFORM_LABEL: Record<FeaturePlatform, string> = { web: 'przeglądarka', desktop: 'desktop', mobile: 'telefon' };

/** Ustawienia → Eksperymentalne (PLAN §15.1 p.7): own toggles + org switch for admins. */
export function ExperimentalPanel() {
  const { org, hasRole } = useSession();
  const qc = useQueryClient();
  const { features, isLoading } = useFeatures();
  const isAdmin = hasRole('admin');
  const here = currentFeaturePlatform();

  const key = featureKeys.all(org.id);
  const onThisPlatform = (f: PreviewFeatureState): PreviewFeatureState => ({ ...f, enabled: f.enabled && f.platforms.includes(here) });
  /**
   * Flip the switch at once (the app may talk to a remote server) and roll back if the save fails.
   * The PUT answers without the platform filter, so the state for this platform is refetched after.
   */
  const toggle = (patch: (f: PreviewFeatureState, enabled: boolean) => PreviewFeatureState) => ({
    onMutate: async ({ id, enabled }: { id: string; enabled: boolean }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<FeaturesResponse>(key);
      if (prev) qc.setQueryData<FeaturesResponse>(key, { features: prev.features.map((f) => (f.id === id ? onThisPlatform(patch(f, enabled)) : f)) });
      return { prev };
    },
    onError: (err: unknown, _vars: unknown, ctx: { prev: FeaturesResponse | undefined } | undefined) => {
      if (ctx?.prev) qc.setQueryData(key, ctx.prev);
      toast.error('Nie udało się zapisać ustawienia', { description: err instanceof Error ? err.message : String(err) });
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: key }),
  });
  const mine = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.put<FeaturesResponse>(`/api/me/features/${id}`, { enabled }),
    ...toggle((f, enabled) => ({ ...f, userEnabled: enabled, enabled: enabled && f.orgEnabled })),
  });
  const orgFlag = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.put<FeaturesResponse>(`/api/orgs/${org.id}/features/${id}`, { enabled: enabled ? null : false }),
    ...toggle((f, enabled) => ({ ...f, orgEnabled: enabled, enabled: enabled && (f.userEnabled ?? f.default) })),
  });

  return (
    <Card>
      <CardHeader
        title="Funkcje eksperymentalne"
        description={
          isAdmin
            ? 'Nowości w fazie podglądu. Mogą się zmieniać lub działać niestabilnie. Twoje przełączniki nie wpływają na innych, a jako administrator możesz też wyłączyć funkcję dla całej organizacji.'
            : 'Nowości w fazie podglądu. Mogą się zmieniać lub działać niestabilnie. Twoje ustawienia nie wpływają na innych.'
        }
      />
      {isLoading ? (
        <div className="flex justify-center p-6">
          <Spinner />
        </div>
      ) : features.length === 0 ? (
        <EmptyState icon={<FlaskConical />} title="Brak funkcji w podglądzie" description="Na razie wszystkie funkcje są dostępne dla wszystkich." />
      ) : (
        <ul className="divide-y divide-border">
          {features.map((f) => (
            <FeatureRow
              key={f.id}
              feature={f}
              here={here}
              isAdmin={isAdmin}
              busy={mine.isPending || orgFlag.isPending}
              onToggle={(enabled) => mine.mutate({ id: f.id, enabled })}
              onToggleOrg={(enabled) => orgFlag.mutate({ id: f.id, enabled })}
            />
          ))}
        </ul>
      )}
    </Card>
  );
}

function FeatureRow({
  feature: f,
  here,
  isAdmin,
  busy,
  onToggle,
  onToggleOrg,
}: {
  feature: PreviewFeatureState;
  here: FeaturePlatform;
  isAdmin: boolean;
  busy: boolean;
  onToggle(enabled: boolean): void;
  onToggleOrg(enabled: boolean): void;
}) {
  const supported = f.platforms.includes(here);
  const mineOn = f.userEnabled ?? f.default;
  return (
    <li className="space-y-2 px-4 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
            {f.name}
            <Badge>Podgląd</Badge>
            {!f.orgEnabled && <Badge tone="warning">Wyłączone w organizacji</Badge>}
            {!supported && <Badge>Niedostępne na tym urządzeniu</Badge>}
          </p>
          <p className="mt-0.5 text-sm text-muted">{f.description}</p>
          <p className="mt-1 text-xs text-subtle">Platformy: {f.platforms.map((p) => PLATFORM_LABEL[p]).join(', ')}</p>
          {!f.orgEnabled && (
            <p className="mt-1 text-xs text-muted">
              {isAdmin
                ? 'Funkcja jest wyłączona dla całej organizacji. Udostępnisz ją przełącznikiem poniżej.'
                : 'Administrator wyłączył tę funkcję dla całej organizacji. Włączyć ją z powrotem może tylko administrator.'}
            </p>
          )}
        </div>
        <Switch checked={mineOn && f.orgEnabled} disabled={busy || !f.orgEnabled} label={`${f.name}: ${mineOn ? 'wyłącz' : 'włącz'} dla siebie`} onChange={onToggle} />
      </div>
      {isAdmin && (
        <div className="flex items-center gap-3 rounded-md bg-surface-2 px-3 py-2">
          <p className="min-w-0 flex-1 text-xs text-muted">Dostępna dla członków organizacji</p>
          <Switch checked={f.orgEnabled} disabled={busy} label={`${f.name}: ${f.orgEnabled ? 'wyłącz' : 'włącz'} w organizacji`} onChange={onToggleOrg} />
        </div>
      )}
    </li>
  );
}
