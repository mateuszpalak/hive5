import { projectResponseSchema, errorMessage, type Project, type UpdateProjectBody } from '@hive/contracts';
import { useRef, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Archive, ArchiveRestore, TriangleAlert } from 'lucide-react';
import { api } from '@/lib/api';
import { coreKeys } from '@/lib/query';
import { useModulesOff } from '@/lib/org-modules';
import { ModuleSlot, slotEntries } from '@/lib/slots';
import { Button, cn, ConfirmDialog, Dialog, Tabs, toast } from '@/ui';
import { uiMessages } from '@/ui/messages';
import { useLeaveGuard } from './leave-guard';
import { draftOf, projectDraftErrors, projectPatch } from './project-draft';
import { ProjectGeneralFields, ProjectIntegrationFields } from './project-fields';
import { projectMessages } from './project.messages';
import { projectSetupMessages } from './project-setup.messages';
import { ProjectReposSection } from './ProjectRepos';
import { useSession } from './session';
import { UnsavedParts } from './unsaved-parts';
import { INTEGRATIONS_TAB, useIntegrationStates } from './use-integration-states';

const TAB_IDS = ['general', 'repositories', 'integrations', 'agents'] as const;
type TabId = (typeof TAB_IDS)[number];

const FIRST_SECTION_WITHOUT_LINE = '[&>*:first-child]:border-t-0 [&>*:first-child]:pt-0';

export function EditProjectDialog({ project, onClose }: { project: Project | null; onClose: () => void }) {
  return project && <ProjectSettings key={project.id} project={project} onClose={onClose} />;
}

function TabMark({ unsaved, broken }: { unsaved: boolean; broken: boolean }) {
  const { t } = projectSetupMessages.useT();
  if (!unsaved && !broken) return null;
  return (
    <>
      {broken ? <TriangleAlert className="size-3.5 text-danger" aria-hidden /> : <span aria-hidden className="size-1.5 rounded-full bg-ink" />}
      <span className="sr-only">, {broken ? t('tab.error') : t('tab.unsaved')}</span>
    </>
  );
}

function ProjectSettings({ project: opened, onClose }: { project: Project; onClose: () => void }) {
  const { org } = useSession();
  const { t } = projectMessages.useT();
  const setup = projectSetupMessages.useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  useModulesOff();
  const panels = useRef<HTMLDivElement>(null);
  const [project, setProject] = useState(opened);
  const [draft, setDraft] = useState(() => draftOf(opened));
  const [tab, setTab] = useState<TabId>('general');
  const [visited, setVisited] = useState<ReadonlySet<TabId>>(new Set(['general']));
  const [openForms, setOpenForms] = useState<Partial<Record<TabId, boolean>>>({});
  const [showErrors, setShowErrors] = useState(false);
  const [stillOpen, setStillOpen] = useState<TabId | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const stateOf = useIntegrationStates();

  const patch = projectPatch(project, draft);
  const errors = projectDraftErrors(draftOf(project), draft);
  const shownErrors = showErrors ? errors : {};
  const broken: Partial<Record<TabId, boolean>> = { general: Boolean(errors.name), integrations: Boolean(errors.sentryProject) };
  const unsaved: Record<TabId, boolean> = {
    general: patch.name !== undefined || patch.description !== undefined || openForms.general === true,
    repositories: openForms.repositories === true,
    integrations: patch.settings !== undefined || openForms.integrations === true,
    agents: openForms.agents === true,
  };
  const tabs = TAB_IDS.filter((id) => id !== 'agents' || slotEntries('project.settings').length > 0);
  const unsavedTabs = tabs.filter((id) => unsaved[id]);
  const archived = project.archivedAt !== null;
  const leaveGuard = useLeaveGuard(unsavedTabs.length > 0);

  const show = (id: TabId) => {
    setVisited((v) => new Set(v).add(id));
    setTab(id);
    panels.current?.scrollTo?.({ top: 0 });
  };
  const refresh = () => void qc.invalidateQueries({ queryKey: coreKeys.projects(org.id) });
  const failed = (err: unknown) => toast.error(t('edit.failed'), { description: errorMessage(err) });
  const save = useMutation({
    mutationFn: (body: UpdateProjectBody) => api.patch(`/api/projects/${project.id}`, body, projectResponseSchema),
    onSuccess: ({ project: updated }) => {
      refresh();
      toast.success(t('edit.saved'));
      const open = tabs.find((id) => openForms[id]);
      if (!open) return onClose();
      setProject(updated);
      setDraft(draftOf(updated));
      setShowErrors(false);
      setStillOpen(open);
      show(open);
    },
    onError: failed,
  });
  const setArchived = useMutation({
    mutationFn: (next: boolean) => api.patch(`/api/projects/${project.id}`, { archived: next }, projectResponseSchema),
    onSuccess: ({ project: updated }, next) => {
      refresh();
      toast.success(next ? t('edit.archived', { name: updated.name }) : t('edit.restored', { name: updated.name }));
      onClose();
    },
    onError: failed,
  });
  const submit = () => {
    setShowErrors(true);
    const wrong = tabs.find((id) => broken[id]);
    if (wrong) show(wrong);
    else save.mutate(patch);
  };
  const requestClose = () => {
    if (unsavedTabs.length > 0) setDiscarding(true);
    else onClose();
  };
  const connect = () => void navigate({ to: '/settings', search: { tab: INTEGRATIONS_TAB } } as never);
  const change = (next: Partial<typeof draft>) => setDraft((d) => ({ ...d, ...next }));

  const slotProps = { projectId: project.id, projectName: project.name };
  const content: Record<TabId, ReactNode> = {
    general: <ProjectGeneralFields draft={draft} errors={shownErrors} onChange={change} />,
    repositories: (
      <>
        <ProjectReposSection project={project} />
        <p className="text-xs text-muted">{t('edit.githubTokenNote')}</p>
        <ModuleSlot name="project.settings.repositories" props={slotProps} />
      </>
    ),
    integrations: (
      <>
        <ProjectIntegrationFields
          draft={draft}
          errors={shownErrors}
          onChange={change}
          stateOf={stateOf}
          onConnect={connect}
          legacyLinearTeam={Boolean(project.settings.linearTeamId)}
          sentryHelp={t('edit.sentryHelpRepos')}
        />
        <ModuleSlot name="project.settings.integrations" props={slotProps} />
      </>
    ),
    agents: <ModuleSlot name="project.settings" props={slotProps} />,
  };

  return (
    <>
      <Dialog
        open
        size="lg"
        onClose={requestClose}
        title={t('edit.title', { name: project.name })}
        description={setup.t('edit.lead')}
        footer={
          <>
            <Button
              variant="ghost"
              className="mr-auto"
              loading={archived && setArchived.isPending}
              icon={archived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
              onClick={() => (archived ? setArchived.mutate(false) : setConfirmArchive(true))}
            >
              {archived ? t('edit.restore') : t('edit.archive')}
            </Button>
            <Button variant="ghost" onClick={requestClose}>
              {t('cancel')}
            </Button>
            <Button variant="primary" loading={save.isPending} disabled={Object.keys(patch).length === 0} onClick={submit}>
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex h-[60dvh] flex-col gap-4">
          <Tabs value={tab} onChange={show} items={tabs.map((id) => ({ id, label: setup.t(`tab.${id}`), badge: <TabMark unsaved={unsaved[id]} broken={showErrors && broken[id] === true} /> }))} />
          <div ref={panels} className="-mx-5 -mb-4 min-h-0 flex-1 overflow-y-auto px-5 pb-4 scrollbar-thin">
            {stillOpen === tab && unsaved[tab] && (
              <p role="status" className="pb-4 text-sm text-muted">
                {setup.t('edit.stillOpen', { tab: setup.t(`tab.${tab}`) })}
              </p>
            )}
            {tabs
              .filter((id) => visited.has(id))
              .map((id) => (
                <div key={id} role="tabpanel" aria-label={setup.t(`tab.${id}`)} hidden={id !== tab} className={cn('space-y-4', id === 'agents' && FIRST_SECTION_WITHOUT_LINE)}>
                  <UnsavedParts onChange={(open) => setOpenForms((f) => ({ ...f, [id]: open }))}>{content[id]}</UnsavedParts>
                </div>
              ))}
          </div>
        </div>
      </Dialog>
      <ConfirmDialog
        open={confirmArchive}
        onClose={() => setConfirmArchive(false)}
        onConfirm={() => setArchived.mutate(true)}
        loading={setArchived.isPending}
        danger
        title={t('edit.archiveConfirm', { name: project.name })}
        description={unsavedTabs.length > 0 ? `${t('edit.archiveBody')} ${setup.t('edit.archiveUnsaved')}` : t('edit.archiveBody')}
        confirmLabel={t('edit.archive')}
      />
      <ConfirmDialog
        open={discarding}
        onClose={() => setDiscarding(false)}
        onConfirm={onClose}
        danger
        title={uiMessages.t('form.leaveTitle')}
        description={setup.t('edit.discardIn', { tabs: unsavedTabs.map((id) => setup.t(`tab.${id}`)).join(', ') })}
        confirmLabel={uiMessages.t('form.leave')}
      />
      {leaveGuard.dialog}
    </>
  );
}
