import { useCallback, useMemo, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { CircleAlert, ListChecks, Plus, Power, Settings2, Zap } from 'lucide-react';
import { ProjectScopeSelect, useMediaQuery, useProjectScope, useSession } from '@/shell';
import { Button, ListEmpty, NavTabs, PageHeader, SectionToolbar, Spinner, usePresence } from '@/ui';
import { useAutomations, useOptions } from './api';
import { AutomationListHeader, AutomationRow } from './AutomationList';
import { AutomationInspector, InspectorFrame } from './AutomationInspector';
import { TemplateCards } from './Templates';
import { describeAction, describeTrigger } from './logic';
import { matchesFilter, type AutomationsFilter, type AutomationsSearch } from './views';
import type { AutomationDef } from './types';
import { automationsMessages } from './messages';
import { automationsListMessages } from './list.messages';

const { t: tr } = automationsMessages;
const { t } = automationsListMessages;

const WIDE_QUERY = '(min-width: 80rem)';

function useFlow() {
  const options = useOptions();
  const { projects } = useSession();
  return useCallback(
    (a: AutomationDef) => {
      const lookup = {
        agent: (id: string) => options.data?.agents?.find((x) => x.id === id)?.name,
        workflow: (id: string) => options.data?.workflows?.find((x) => x.id === id)?.name,
        channel: (id: string) => options.data?.channels?.find((x) => x.id === id)?.name,
        project: (id: string) => projects.find((p) => p.id === id)?.name,
      };
      const trigger = describeTrigger(a.trigger, options.data);
      const steps = a.actions.map((action) => describeAction(action, lookup)).join(' · ');
      return steps ? `${trigger}  →  ${steps}` : trigger;
    },
    [options.data, projects],
  );
}

export function AutomationsPage() {
  const { project, projects, user, hasRole } = useSession();
  const automations = useAutomations();
  const options = useOptions();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const search = useSearch({ strict: false }) as AutomationsSearch;
  const filter: AutomationsFilter = search.filter ?? 'all';
  const scope = useProjectScope();
  const wide = useMediaQuery(WIDE_QUERY);
  const flow = useFlow();

  const all = useMemo(() => automations.data ?? [], [automations.data]);
  const inScope = all.filter((a) => scope.matches(a.projectId, { withUnscoped: true }));
  const q = query.trim().toLowerCase();
  const visible = inScope.filter((a) => matchesFilter(a, filter)).filter((a) => !q || a.name.toLowerCase().includes(q) || a.description.toLowerCase().includes(q));

  const failing = inScope.filter((a) => matchesFilter(a, 'failing')).length;
  const member = (id: string) => options.data?.members.find((m) => m.id === id);
  const canEdit = (a: AutomationDef) => a.ownerId === user.id || a.createdBy === user.id || hasRole('admin');
  const canRun = (a: AutomationDef) => a.ownerId === user.id || hasRole('admin');

  const select = useCallback(
    (id: string | null) => void navigate({ to: '/automations', search: { ...(search.filter ? { filter: search.filter } : {}), ...(id ? { selected: id } : {}) } as never, replace: true }),
    [navigate, search.filter],
  );
  const close = useCallback(() => select(null), [select]);

  const inspectedId = search.selected ?? (wide ? visible[0]?.id : undefined);
  const inspected = inspectedId ? all.find((a) => a.id === inspectedId) : undefined;
  const overlay = usePresence(!wide && !!search.selected && !!inspected);
  const [overlayItem, setOverlayItem] = useState<AutomationDef | undefined>(inspected);
  if (!wide && inspected && inspected !== overlayItem) setOverlayItem(inspected);

  const newAutomation = () => void navigate({ to: '/automations/new' });

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <PageHeader
          title={tr('automations')}
          description={t('description')}
          actions={
            <>
              {hasRole('admin') && (
                <Link to="/settings" search={{ tab: 'automations-integrations' } as never} className="hidden sm:block">
                  <Button variant="ghost" icon={<Settings2 className="size-4" />}>
                    {tr('integrations')}
                  </Button>
                </Link>
              )}
              <Button variant="neutral" icon={<Plus className="size-4" />} onClick={newAutomation}>
                {tr('newAutomation')}
              </Button>
            </>
          }
        />
        <NavTabs<AutomationsFilter>
          label={tr('automations')}
          className="md:hidden"
          value={filter}
          items={[
            { id: 'all', label: tr('all'), icon: <ListChecks />, to: '/automations' },
            { id: 'enabled', label: tr('on2'), icon: <Power />, to: '/automations', search: { filter: 'enabled' } },
            { id: 'failing', label: tr('failing', { value: failing ? ` (${failing})` : '' }), icon: <CircleAlert />, to: '/automations', search: { filter: 'failing' } },
          ]}
        />
        {all.length > 0 && (
          <SectionToolbar
            search={{ value: query, onChange: setQuery, placeholder: tr('searchAutomations'), label: tr('search') }}
            filters={<ProjectScopeSelect state={scope} />}
            below={project && scope.scope === 'current' && <p className="text-xs text-muted">{tr('showingAutomationsOfTheProject', { name: project.name })}</p>}
          />
        )}

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="@container mx-auto w-full max-w-6xl px-4 pt-1 pb-6 sm:px-6">
            {automations.isLoading ? (
              <div className="flex justify-center py-16">
                <Spinner />
              </div>
            ) : automations.isError ? (
              <ListEmpty icon={<Zap />} action={<Button onClick={() => void automations.refetch()}>{tr('tryAgain')}</Button>}>
                {tr('couldNotLoadTheAutomations')}: {(automations.error as Error).message}
              </ListEmpty>
            ) : all.length === 0 ? (
              <div className="space-y-4 pt-3">
                <ListEmpty
                  icon={<Zap />}
                  action={
                    <Button variant="primary" icon={<Plus className="size-4" />} onClick={newAutomation}>
                      {tr('newAutomation')}
                    </Button>
                  }
                >
                  {tr('startFromAReadyTemplate')}
                </ListEmpty>
                <TemplateCards className="sm:grid-cols-3 md:hidden" />
              </div>
            ) : visible.length === 0 ? (
              <ListEmpty>{tr('nothingMatchesTheFilters')}</ListEmpty>
            ) : (
              <>
                <AutomationListHeader />
                <ul aria-label={tr('automations')}>
                  {visible.map((a) => (
                    <AutomationRow
                      key={a.id}
                      automation={a}
                      flow={flow(a)}
                      projectName={projects.find((p) => p.id === a.projectId)?.name}
                      owner={member(a.ownerId)}
                      canEdit={canEdit(a)}
                      selected={a.id === inspectedId}
                      onSelect={() => select(a.id)}
                    />
                  ))}
                </ul>
                <section aria-label={tr('templates')} className="mt-6 md:hidden">
                  <h2 className="pb-2 text-xs font-medium text-subtle">{t('templatesHint')}</h2>
                  <TemplateCards />
                </section>
              </>
            )}
          </div>
        </div>
      </div>
      {wide && inspected && (
        <InspectorFrame inline state="open" onClose={close}>
          <AutomationInspector key={inspected.id} automation={inspected} canEdit={canRun(inspected)} onClose={close} closable={false} />
        </InspectorFrame>
      )}
      {!wide && overlay.mounted && overlayItem && (
        <div ref={overlay.ref} className="contents">
          <InspectorFrame inline={false} state={overlay.state} onClose={close}>
            <AutomationInspector key={overlayItem.id} automation={overlayItem} canEdit={canRun(overlayItem)} onClose={close} closable />
          </InspectorFrame>
        </div>
      )}
    </div>
  );
}
