import { featuresResponseSchema } from '@hive/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FlaskConical } from 'lucide-react';
import type { FeaturePlatform, FeaturesResponse, PreviewFeatureState } from '@hive/contracts';
import { api } from '@/lib/api';
import { currentFeaturePlatform, featureKeys, useFeatures } from '@/lib/features';
import { useModulesOff } from '@/lib/org-modules';
import { Badge, ListEmpty, ListGroup, ListSection, SettingRow, Switch, toast } from '@/ui';
import { previewGroups } from './feature-modules';
import { moduleDescription, moduleName } from './modules.messages';
import { useToggleModule } from './ModulesPanel';
import { useSession } from './session';
import { settingsMessages } from './settings.messages';

export function featureText(f: Pick<PreviewFeatureState, 'id' | 'name' | 'description'>, field: 'name' | 'description'): string {
  const key = `exp.feature.${f.id}.${field}`;
  return key in settingsMessages.catalogs.en ? (settingsMessages.t as (key: string) => string)(key) : f[field];
}

export function ExperimentalPanel() {
  const { t } = settingsMessages.useT();
  const { org, hasRole } = useSession();
  const qc = useQueryClient();
  const { features, isLoading } = useFeatures();
  const isAdmin = hasRole('admin');
  const here = currentFeaturePlatform();

  const key = featureKeys.all(org.id);
  const onThisPlatform = (f: PreviewFeatureState): PreviewFeatureState => ({ ...f, enabled: f.enabled && f.platforms.includes(here) });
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
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.put(`/api/me/features/${id}`, { enabled }, featuresResponseSchema),
    ...toggle((f, enabled) => ({ ...f, userEnabled: enabled, enabled: enabled && f.orgEnabled })),
  });
  const orgFlag = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.put(`/api/orgs/${org.id}/features/${id}`, { enabled: enabled ? null : false }, featuresResponseSchema),
    ...toggle((f, enabled) => ({ ...f, orgEnabled: enabled, enabled: enabled && (f.userEnabled ?? f.default) })),
  });

  const off = useModulesOff();
  const toggleModule = useToggleModule();
  const busy = mine.isPending || orgFlag.isPending || toggleModule.isPending;

  if (isLoading) return null;
  if (features.length === 0) {
    return (
      <ListEmpty title={t('exp.empty')} icon={<FlaskConical />}>
        {t('exp.emptyBody')}
      </ListEmpty>
    );
  }

  const setForOrg = (feature: PreviewFeatureState, ownModule: string | null, enabled: boolean) => {
    if (!ownModule) return orgFlag.mutate({ id: feature.id, enabled });
    if (enabled && !feature.orgEnabled) orgFlag.mutate({ id: feature.id, enabled });
    if (enabled === off.has(ownModule)) toggleModule.mutate({ id: ownModule, enabled });
  };
  const row = (feature: PreviewFeatureState, moduleId: string | null, ownModule: string | null) => {
    const moduleOn = !moduleId || !off.has(moduleId);
    return (
      <FeatureRow
        key={feature.id}
        feature={feature}
        supported={feature.platforms.includes(here)}
        orgOn={moduleOn && feature.orgEnabled}
        orgLocked={!moduleOn && !ownModule}
        isAdmin={isAdmin}
        busy={busy}
        onToggle={(enabled) => mine.mutate({ id: feature.id, enabled })}
        onToggleOrg={(enabled) => setForOrg(feature, ownModule, enabled)}
      />
    );
  };
  const groups = previewGroups(features);
  const single = groups.filter((g) => g.features.length === 1);
  const several = groups.filter((g) => g.features.length > 1);

  return (
    <div className="space-y-5">
      {single.length > 0 && (
        <ListSection title={t('exp.title')} description={isAdmin ? t('exp.descriptionAdmin') : t('exp.description')}>
          <ListGroup aria-label={t('exp.title')}>{single.map((g) => row(g.features[0]!, g.moduleId, g.moduleId))}</ListGroup>
        </ListSection>
      )}
      {several.map(({ moduleId, features: tools }) => {
        const name = moduleName(moduleId ?? '');
        const on = !moduleId || !off.has(moduleId);
        return (
          <ListSection
            key={moduleId}
            title={name}
            description={moduleDescription(moduleId ?? '')}
            actions={
              isAdmin && moduleId ? (
                <ScopedSwitch
                  text={t('exp.forOrg')}
                  checked={on}
                  disabled={busy}
                  label={t('exp.toggleOrg', { name, action: on ? t('turnOff') : t('turnOn') })}
                  onChange={(enabled) => toggleModule.mutate({ id: moduleId, enabled })}
                />
              ) : undefined
            }
          >
            <ListGroup aria-label={name}>{tools.map((f) => row(f, moduleId, null))}</ListGroup>
          </ListSection>
        );
      })}
    </div>
  );
}

export function useExperimentalValue(): string | null {
  const { t } = settingsMessages.useT();
  const { features } = useFeatures();
  const off = useModulesOff();
  if (features.length === 0) return null;
  const on = previewGroups(features).flatMap((g) => (g.moduleId && off.has(g.moduleId) ? [] : g.features.filter((f) => f.enabled)));
  return on.length ? t('exp.valueOn', { list: on.map((f) => featureText(f, 'name')).join(', ') }) : t('exp.valueNone');
}

function ScopedSwitch({ text, checked, disabled, label, onChange }: { text: string; checked: boolean; disabled: boolean; label: string; onChange: (enabled: boolean) => void }) {
  return (
    <span className="flex min-w-28 flex-col items-center gap-1 text-xs font-normal text-muted">
      <span aria-hidden>{text}</span>
      <Switch checked={checked} disabled={disabled} label={label} onChange={onChange} />
    </span>
  );
}

function FeatureRow({
  feature: f,
  supported,
  orgOn,
  orgLocked,
  isAdmin,
  busy,
  onToggle,
  onToggleOrg,
}: {
  feature: PreviewFeatureState;
  supported: boolean;
  orgOn: boolean;
  orgLocked: boolean;
  isAdmin: boolean;
  busy: boolean;
  onToggle(enabled: boolean): void;
  onToggleOrg(enabled: boolean): void;
}) {
  const { t } = settingsMessages;
  const mineOn = f.userEnabled ?? f.default;
  const name = featureText(f, 'name');
  return (
    <SettingRow
      title={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {name}
          {!orgOn && <Badge tone="warning">{t('exp.orgOff')}</Badge>}
          {!supported && <Badge>{t('exp.unsupported')}</Badge>}
        </span>
      }
      description={
        <>
          <span className="block">{featureText(f, 'description')}</span>
          {!supported && <span className="mt-0.5 block text-subtle">{t('exp.platforms', { list: f.platforms.map((p: FeaturePlatform) => t(`exp.platform.${p}`)).join(', ') })}</span>}
          {!orgOn && !isAdmin && <span className="mt-0.5 block">{t('exp.orgOffMember')}</span>}
        </>
      }
      control={
        <>
          {isAdmin && (
            <ScopedSwitch text={t('exp.forOrg')} checked={orgOn} disabled={busy || orgLocked} label={t('exp.toggleOrg', { name, action: orgOn ? t('turnOff') : t('turnOn') })} onChange={onToggleOrg} />
          )}
          <ScopedSwitch
            text={t('exp.forMe')}
            checked={mineOn && orgOn}
            disabled={busy || !orgOn}
            label={t('exp.toggleMine', { name, action: mineOn ? t('turnOff') : t('turnOn') })}
            onChange={onToggle}
          />
        </>
      }
    />
  );
}
