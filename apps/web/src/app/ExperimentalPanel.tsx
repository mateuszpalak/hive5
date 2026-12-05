import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FlaskConical } from 'lucide-react';
import type { FeaturePlatform, FeaturesResponse, PreviewFeatureState } from '@hive/contracts';
import { api } from '@/lib/api';
import { currentFeaturePlatform, featureKeys, useFeatures } from '@/lib/features';
import { Badge, ListEmpty, ListGroup, ListSection, SettingRow, Spinner, Switch, toast } from '@/ui';
import { useSession } from './session';
import { settingsMessages } from './settings.messages';

/**
 * PLQ-494: a feature's name or description in the app language when the catalog has it
 * (`exp.feature.<id>.<field>`); otherwise the English text from `preview-features.json`.
 */
export function featureText(f: Pick<PreviewFeatureState, 'id' | 'name' | 'description'>, field: 'name' | 'description'): string {
  const key = `exp.feature.${f.id}.${field}`;
  return key in settingsMessages.catalogs.en ? (settingsMessages.t as (key: string) => string)(key) : f[field];
}

/** Settings → Experimental (PLAN §15.1 p.7): own toggles + org switch for admins. */
export function ExperimentalPanel() {
  const { t } = settingsMessages.useT();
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
      toast.error(settingsMessages.t('saveFailed'), { description: err instanceof Error ? err.message : String(err) });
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
    <ListSection title={t('exp.title')} description={isAdmin ? t('exp.descriptionAdmin') : t('exp.description')}>
      {isLoading ? (
        <div className="flex justify-center rounded-xl bg-fill p-6">
          <Spinner />
        </div>
      ) : features.length === 0 ? (
        <ListEmpty icon={<FlaskConical />}>
          <span className="block font-medium text-fg">{t('exp.empty')}</span>
          {t('exp.emptyBody')}
        </ListEmpty>
      ) : (
        <ListGroup aria-label={t('exp.title')}>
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
        </ListGroup>
      )}
    </ListSection>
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
  const { t } = settingsMessages;
  const supported = f.platforms.includes(here);
  const mineOn = f.userEnabled ?? f.default;
  const name = featureText(f, 'name');
  return (
    <SettingRow
      title={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {name}
          <Badge>{t('exp.preview')}</Badge>
          {!f.orgEnabled && <Badge tone="warning">{t('exp.orgOff')}</Badge>}
          {!supported && <Badge>{t('exp.unsupported')}</Badge>}
        </span>
      }
      description={
        <>
          <span className="block">{featureText(f, 'description')}</span>
          <span className="mt-0.5 block text-subtle">{t('exp.platforms', { list: f.platforms.map((p: FeaturePlatform) => t(`exp.platform.${p}`)).join(', ') })}</span>
          {!f.orgEnabled && <span className="mt-0.5 block">{isAdmin ? t('exp.orgOffAdmin') : t('exp.orgOffMember')}</span>}
        </>
      }
      control={<Switch checked={mineOn && f.orgEnabled} disabled={busy || !f.orgEnabled} label={t('exp.toggleMine', { name, action: mineOn ? t('turnOff') : t('turnOn') })} onChange={onToggle} />}
    >
      {isAdmin && (
        // the org switch is a sub-option of the row: indented under a hairline, no tinted band
        <div className="flex items-center gap-3 border-t border-border-faint pt-2">
          <p className="min-w-0 flex-1 text-xs text-muted">{t('exp.orgAvailable')}</p>
          <Switch checked={f.orgEnabled} disabled={busy} label={t('exp.toggleOrg', { name, action: f.orgEnabled ? t('turnOff') : t('turnOn') })} onChange={onToggleOrg} />
        </div>
      )}
    </SettingRow>
  );
}
