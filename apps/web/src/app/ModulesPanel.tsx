import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Blocks } from 'lucide-react';
import { modulesResponseSchema, type ModuleDependencyDetails, type ModulesResponse, type ModuleState } from '@hive/contracts';
import { api, ApiError } from '@/lib/api';
import { useWsEvent } from '@/lib/hooks';
import { orgModules } from '@/lib/org-modules';
import { useServerCapability } from '@/lib/server-contract';
import { Badge, ListEmpty, ListGroup, ListSection, SettingRow, Spinner, Switch, toast } from '@/ui';
import { useSession } from './session';
import { moduleDescription, moduleName, modulesMessages } from './modules.messages';

export const orgModuleKeys = {
  all: (orgId: string) => ['core', 'modules', orgId] as const,
};

/** every module of the current org with its state (`GET /api/modules`); off on a server without `org-modules` */
export function useOrgModules(): { modules: ModuleState[]; isLoading: boolean; error: unknown } {
  const { org } = useSession();
  const qc = useQueryClient();
  const supported = useServerCapability('org-modules') === true;
  const query = useQuery({
    queryKey: orgModuleKeys.all(org.id),
    queryFn: async () => {
      const res = await api.get('/api/modules', modulesResponseSchema);
      orgModules.setStates(org.id, res.modules);
      return res;
    },
    enabled: supported,
    staleTime: 60_000,
  });
  useWsEvent('modules.changed', (p) => {
    if (p.orgId === org.id) qc.setQueryData<ModulesResponse>(orgModuleKeys.all(org.id), { modules: p.modules });
  });
  const modules = useMemo(() => query.data?.modules ?? [], [query.data]);
  return { modules, isLoading: supported && query.isLoading, error: query.error };
}

const names = (ids: readonly string[]) => ids.map(moduleName).join(', ');

/** the refusal of a 409 `module_dependency` in words, or null for any other error */
export function dependencyRefusal(err: unknown): string | null {
  if (!(err instanceof ApiError) || err.code !== 'module_dependency') return null;
  const d = (err.details ?? {}) as Partial<ModuleDependencyDetails>;
  const name = moduleName(typeof d.module === 'string' ? d.module : '');
  if (Array.isArray(d.dependents) && d.dependents.length) return modulesMessages.t('refusedOff', { list: names(d.dependents), name });
  if (Array.isArray(d.missing) && d.missing.length) return modulesMessages.t('refusedOn', { list: names(d.missing), name });
  return null;
}

/**
 * Settings → Modules (PLQ-639, D86): an org admin or owner switches the optional modules on and off
 * for the whole org; core modules are listed as always on. Shown only on a server with the
 * capability `org-modules` and only to admins and owners (`settingsPanelDefs`).
 */
export function ModulesPanel() {
  const { t } = modulesMessages.useT();
  const { org } = useSession();
  const qc = useQueryClient();
  const { modules, isLoading, error } = useOrgModules();
  const key = orgModuleKeys.all(org.id);

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.put(`/api/orgs/${org.id}/modules/${id}`, { enabled }, modulesResponseSchema),
    onSuccess: (res, { id, enabled }) => {
      qc.setQueryData<ModulesResponse>(key, res);
      orgModules.setStates(org.id, res.modules);
      toast.success(t(enabled ? 'turnedOn' : 'turnedOff', { name: moduleName(id) }));
    },
    onError: (err) => {
      const refusal = dependencyRefusal(err);
      toast.error(t('saveFailed'), { description: refusal ?? (err instanceof Error ? err.message : String(err)) });
    },
  });

  if (isLoading) {
    return (
      <div className="flex justify-center rounded-xl bg-fill p-6">
        <Spinner />
      </div>
    );
  }
  if (error || !modules.length) {
    return (
      <ListEmpty icon={<Blocks />}>
        <span className="block font-medium text-fg">{t('loadFailed')}</span>
        {error instanceof Error ? error.message : null}
      </ListEmpty>
    );
  }

  const optional = modules.filter((m) => m.optional).sort(byName);
  const core = modules.filter((m) => !m.optional).sort(byName);
  const neededBy = (id: string) => modules.filter((m) => m.enabled && m.requires.includes(id)).map((m) => m.id);

  return (
    <div className="space-y-8">
      <ListSection title={t('optional')} description={t('description')}>
        <ListGroup aria-label={t('optional')}>
          {optional.map((m) => (
            <ModuleRow key={m.id} module={m} neededBy={neededBy(m.id)} busy={toggle.isPending && toggle.variables.id === m.id} onToggle={(enabled) => toggle.mutate({ id: m.id, enabled })} />
          ))}
        </ListGroup>
      </ListSection>
      <ListSection title={t('core')} description={t('coreDescription')}>
        <ListGroup aria-label={t('core')}>
          {core.map((m) => (
            <ModuleRow key={m.id} module={m} neededBy={[]} busy={false} />
          ))}
        </ListGroup>
      </ListSection>
    </div>
  );
}

function byName(a: ModuleState, b: ModuleState): number {
  return moduleName(a.id).localeCompare(moduleName(b.id));
}

function ModuleRow({ module: m, neededBy, busy, onToggle }: { module: ModuleState; neededBy: string[]; busy: boolean; onToggle?: (enabled: boolean) => void }) {
  const { t } = modulesMessages;
  const name = moduleName(m.id);
  const description = moduleDescription(m.id);
  return (
    <SettingRow
      title={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {name}
          {!m.optional ? <Badge>{t('alwaysOn')}</Badge> : !m.enabled && <Badge>{t('off')}</Badge>}
        </span>
      }
      description={
        description || m.requires.length || neededBy.length ? (
          <>
            {description && <span className="block">{description}</span>}
            {m.requires.length > 0 && <span className="mt-0.5 block text-subtle">{t('needs', { list: names(m.requires) })}</span>}
            {neededBy.length > 0 && <span className="mt-0.5 block text-subtle">{t('neededBy', { list: names(neededBy) })}</span>}
          </>
        ) : undefined
      }
      control={onToggle ? <Switch checked={m.enabled} disabled={busy} label={t('toggle', { name, action: m.enabled ? t('turnOff') : t('turnOn') })} onChange={onToggle} /> : undefined}
    />
  );
}
