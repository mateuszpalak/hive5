import { useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ArrowLeft, Pencil, Play, Power, PowerOff, Trash2 } from 'lucide-react';
import { PageMenu, useBreadcrumbTail, useMediaQuery, usePublishMenu, useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, EmptyState, Spinner, toast } from '@/ui';
import { useAutomation, useDeleteAutomation, useOptions, useRunNow, useSaveAutomation } from './api';
import { RunDot } from './AutomationList';
import { NextRun } from './components';
import { DefinitionPanel } from './detail/DefinitionPanel';
import { RunHistory } from './detail/RunHistory';
import { RUN_STATUS, automationToCatalogFile, describeTrigger, formatDateTime, timeAgo } from './logic';
import type { AutomationDef } from './types';
import { automationsListMessages } from './list.messages';
import { automationsMessages } from './messages';
import { automationPageMessages } from './page.messages';
import { errorMessage, optionalErrorMessage } from '@hive/contracts';

const { t, rich } = automationsMessages;
const { t: td } = automationPageMessages;

const WIDE_QUERY = '(min-width: 64rem)';

export function slugOf(name: string): string {
  return (
    name
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .replace(/ł/g, 'l')
      .replace(/Ł/g, 'L')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'automatyzacja'
  );
}

export function AutomationDetailPage() {
  const { automationId } = useParams({ strict: false }) as { automationId: string };
  const automation = useAutomation(automationId);
  useBreadcrumbTail(automation.data?.name);
  if (automation.isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (!automation.data) {
    return (
      <EmptyState
        className="h-full"
        title={t('automationNotFound')}
        description={optionalErrorMessage(automation.error)}
        action={
          <Link to="/automations">
            <Button>{t('backToTheList')}</Button>
          </Link>
        }
      />
    );
  }
  return <Detail automation={automation.data} />;
}

function RunNowButton({ automation: a }: { automation: AutomationDef }) {
  const runNow = useRunNow();
  return (
    <Button
      variant="secondary"
      icon={<Play className="size-3.5" />}
      loading={runNow.isPending}
      onClick={() =>
        runNow.mutate({ id: a.id }, { onSuccess: () => toast.success(t('startedTheResultWillShow')), onError: (err) => toast.error(t('couldNotStart'), { description: errorMessage(err) }) })
      }
    >
      {t('runNow')}
    </Button>
  );
}

function DetailMenu({ automation: a, onDelete }: { automation: AutomationDef; onDelete: () => void }) {
  const navigate = useNavigate();
  const options = useOptions();
  const save = useSaveAutomation();
  const publish = usePublishMenu({
    kind: 'automation',
    slug: a.catalogSlug ?? slugOf(a.name),
    name: a.name,
    ...(a.catalogSlug ? { disabledReason: t('theAutomationComesFromThe') } : {}),
    build: () => ({
      kind: 'automation',
      slug: slugOf(a.name),
      name: a.name,
      description: a.description || describeTrigger(a.trigger, options.data),
      category: 'automation',
      content: JSON.stringify(automationToCatalogFile(a, { agents: options.data?.agents ?? null, workflows: options.data?.workflows ?? null }), null, 2),
    }),
  });
  const switchOnOff = () => save.mutate({ id: a.id, input: { enabled: !a.enabled } }, { onError: (err) => toast.error(t('couldNotChange'), { description: errorMessage(err) }) });
  return (
    <>
      <PageMenu
        label={td('more')}
        items={[
          { label: t('edit'), icon: <Pencil />, onSelect: () => void navigate({ to: '/automations/$automationId/edit', params: { automationId: a.id } }) },
          { label: a.enabled ? t('turnOff') : t('turnOn'), icon: a.enabled ? <PowerOff /> : <Power />, disabled: save.isPending, onSelect: switchOnOff },
          ...publish.items,
          { type: 'separator' },
          { label: t('delete'), icon: <Trash2 />, danger: true, onSelect: onDelete },
        ]}
      />
      {publish.dialog}
    </>
  );
}

function StatusLine({ automation: a, projectName }: { automation: AutomationDef; projectName: string | undefined }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge tone={a.enabled ? 'success' : 'idle'}>{a.enabled ? t('on') : t('off')}</Badge>
      <Badge tone="tag">
        {a.lastStatus && <RunDot status={a.lastStatus} />}
        {td('lastRun', { status: a.lastStatus ? RUN_STATUS[a.lastStatus].label : td('notRunYet') })}
      </Badge>
      {projectName && <Badge tone="tag">{projectName}</Badge>}
      {a.catalogSlug && <Badge tone="tag">Marketplace</Badge>}
      {a.lastRunAt && (
        <span className="text-small text-muted" title={formatDateTime(a.lastRunAt)}>
          {timeAgo(a.lastRunAt)}
        </span>
      )}
      {a.enabled && <NextRun iso={a.nextRunAt} />}
    </div>
  );
}

function NeedsSetup({ automation: a }: { automation: AutomationDef }) {
  const { hasRole } = useSession();
  const missing = a.configMissing ?? [];
  if (!a.catalogSlug || missing.length === 0) return null;
  const fields = <strong className="font-medium">{missing.join(', ')}</strong>;
  return (
    <p role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <Badge tone="warning">{t('needsSetup')}</Badge>
      <span className="min-w-0">{a.enabled ? automationsListMessages.rich('notFilledIn', { fields }) : rich('fillInSettings', { fields })}</span>
      {hasRole('admin') && (
        <a href={`/marketplace/item/automation/${a.catalogSlug}?tab=settings`} className="font-medium text-link underline-offset-2 hover:text-link-hover hover:underline">
          {t('openSettings')}
        </a>
      )}
    </p>
  );
}

function Detail({ automation: a }: { automation: AutomationDef }) {
  const { user, hasRole, projects } = useSession();
  const navigate = useNavigate();
  const options = useOptions();
  const remove = useDeleteAutomation();
  const wide = useMediaQuery(WIDE_QUERY);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const canEdit = a.ownerId === user.id || hasRole('admin');
  const projectName = a.projectId ? projects.find((p) => p.id === a.projectId)?.name : undefined;
  const definition = <DefinitionPanel automation={a} canPoll={canEdit} />;

  return (
    <div className="flex h-full min-h-0">
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-4 py-4 sm:px-6 sm:py-6 lg:px-10">
          <div data-page-header className="flex items-start gap-2">
            <Link
              to="/automations"
              aria-label={t('backToTheList')}
              title={t('backToTheList')}
              className="-ml-1.5 grid size-control-md shrink-0 place-items-center rounded-sm text-muted transition-colors hover:bg-selected hover:text-ink md:hidden [&>svg]:size-4"
            >
              <ArrowLeft />
            </Link>
            <div className="min-w-0 flex-1">
              <h1 className="text-lg break-words sm:text-xl">{a.name}</h1>
              <p className="mt-0.5 text-sm text-muted">{describeTrigger(a.trigger, options.data)}</p>
            </div>
            {canEdit && (
              <div className="flex shrink-0 items-center gap-1">
                <RunNowButton automation={a} />
                <DetailMenu automation={a} onDelete={() => setConfirmDelete(true)} />
              </div>
            )}
          </div>
          <StatusLine automation={a} projectName={projectName} />
          <NeedsSetup automation={a} />
          {!wide && <section className="rounded-lg border border-line-strong bg-panel p-4">{definition}</section>}
          <RunHistory automationId={a.id} />
        </div>
      </div>
      {wide && (
        <aside aria-label={t('automationDefinition')} className="w-[360px] shrink-0 overflow-y-auto border-l border-line bg-panel p-[18px] scrollbar-thin">
          {definition}
        </aside>
      )}
      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        danger
        loading={remove.isPending}
        title={t('deleteTheAutomation')}
        description={t('andItsRunHistoryWill', { name: a.name })}
        confirmLabel={t('delete')}
        onConfirm={() =>
          remove.mutate(a.id, {
            onSuccess: () => {
              toast.success(t('automationDeleted'));
              void navigate({ to: '/automations' });
            },
            onError: (err) => toast.error(t('couldNotDelete'), { description: errorMessage(err) }),
          })
        }
      />
    </div>
  );
}
