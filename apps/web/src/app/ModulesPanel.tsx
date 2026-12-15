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

const EXPERIMENTAL_MODULES: ReadonlySet<string> = new Set(['workspace-tools']);

const names = (ids: readonly string[]) => ids.map(moduleName).join(', ');

export function dependencyRefusal(err: unknown): string | null {
  if (!(err instanceof ApiError) || err.code !== 'module_dependency') return null;
  const d = (err.details ?? {}) as Partial<ModuleDependencyDetails>;
  const name = moduleName(typeof d.module === 'string' ? d.module : '');
  if (Array.isArray(d.dependents) && d.dependents.length) return modulesMessages.t('refusedOff', { list: names(d.dependents), name });
  if (Array.isArray(d.missing) && d.missing.length) return modulesMessages.t('refusedOn', { list: names(d.missing), name });
  return null;
}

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
      <ListEmpty title={t('loadFailed')} icon={<Blocks />}>
        {error instanceof Error ? error.message : null}
      </ListEmpty>
    );
  }

  const optional = modules.filter((m) => m.optional).sort(byName);
  const core = modules.filter((m) => !m.optional).sort(byName);
  const neededBy = (id: string) => modules.filter((m) => m.enabled && m.requires.includes(id)).map((m) => m.id);

  return (
    <div className="space-y-5">
      <ListSection title={t('optional')} description={t('description')}>
        <ListGroup aria-label={t('optional')}>
          {optional.map((m) => (
            <ModuleRow key={m.id} module={m} neededBy={neededBy(m.id)} busy={toggle.isPending && toggle.variables.id === m.id} onToggle={(enabled) => toggle.mutate({ id: m.id, enabled })} />
          ))}
        </ListGroup>
      </ListSection>
      <section aria-labelledby="modules-always-on" className="space-y-2">
        <h2 id="modules-always-on" className="text-xs font-medium text-subtle">
          {t('core')}
        </h2>
        <ul role="list" className="flex flex-wrap gap-1.5">
          {core.map((m) => (
            <li key={m.id} title={moduleDescription(m.id) || undefined} className="flex h-control-sm items-center rounded-sm border border-line px-2 text-small text-muted">
              {moduleName(m.id)}
            </li>
          ))}
        </ul>
        <p className="text-xs text-subtle">{t('coreDescription')}</p>
      </section>
    </div>
  );
}

function byName(a: ModuleState, b: ModuleState): number {
  return moduleName(a.id).localeCompare(moduleName(b.id));
}

function ModuleRow({ module: m, neededBy, busy, onToggle }: { module: ModuleState; neededBy: string[]; busy: boolean; onToggle: (enabled: boolean) => void }) {
  const { t } = modulesMessages;
  const name = moduleName(m.id);
  const description = moduleDescription(m.id);
  const deps = [m.requires.length > 0 && t('needs', { list: names(m.requires) }), neededBy.length > 0 && t('neededBy', { list: names(neededBy) })].filter(Boolean);
  return (
    <SettingRow
      title={
        EXPERIMENTAL_MODULES.has(m.id) ? (
          <span className="inline-flex flex-wrap items-center gap-2">
            {name}
            <Badge tone="tag">{t('experimental')}</Badge>
          </span>
        ) : (
          name
        )
      }
      description={
        description || deps.length ? (
          <>
            {description && <span className="block">{description}</span>}
            {deps.map((d) => (
              <span key={String(d)} className="mt-0.5 block font-mono text-xs text-subtle">
                {d}
              </span>
            ))}
          </>
        ) : undefined
      }
      control={<Switch checked={m.enabled} disabled={busy} label={t('toggle', { name, action: m.enabled ? t('turnOff') : t('turnOn') })} onChange={onToggle} />}
    />
  );
}
