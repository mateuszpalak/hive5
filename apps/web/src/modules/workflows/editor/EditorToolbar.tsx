import { Link } from '@tanstack/react-router';
import { ArrowLeft, Gauge, History, Laptop, ListChecks, MoreHorizontal, Play, Save, Sparkles, Store, TriangleAlert, XCircle } from 'lucide-react';
import { PublishButton, TopBarActions, useBreadcrumbTail } from '@/shell';
import { Badge, Button, cn, Input, Menu, shortcutTooltip } from '@/ui';
import { graphToWorkflowFile } from '../graph-utils';
import { LongFlowChip } from '../LongFlowSettings';
import { formatDateTime } from '../meta';
import { workflowsMessages } from '../messages';
import type { Catalog, GraphIssue, WorkflowDetail } from '../types';

const { t: tr } = workflowsMessages;

interface ToolbarProps {
  detail: WorkflowDetail;
  catalog: Catalog | undefined;
  isDraft: boolean;
  name: string;
  onName: (name: string) => void;
  issues: GraphIssue[];
  errors: GraphIssue[];
  dirty: boolean;
  saving: boolean;
  decideSupported: boolean;
  showDraftButton: boolean;
  onShowDraft: () => void;
  onShowIssues: () => void;
  onShowRuns: () => void;
  onRestoreVersion: (version: number) => void;
  onLongFlow: () => void;
  onRunWhere: () => void;
  onLaunch: () => void;
  onSave: () => void;
}

function ProblemsButton({ issues, errors, onClick }: { issues: GraphIssue[]; errors: GraphIssue[]; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-haspopup="dialog"
      data-problems={errors.length ? 'error' : issues.length ? 'warning' : 'none'}
      className="inline-flex h-control-sm shrink-0 items-center gap-1.5 rounded-sm px-1.5 text-xs whitespace-nowrap text-muted transition-colors hover:bg-selected hover:text-ink focus-visible:outline-2 focus-visible:outline-honey"
    >
      {errors.length ? (
        <XCircle className="size-3.5 text-danger" aria-hidden />
      ) : issues.length ? (
        <TriangleAlert className="size-3.5" aria-hidden />
      ) : (
        <span className="size-1.5 rounded-full bg-done" aria-hidden />
      )}
      {errors.length ? tr('errorsCount', { count: errors.length }) : issues.length ? tr('issuesCount', { count: issues.length }) : tr('valid')}
    </button>
  );
}

function NameAndState(props: ToolbarProps) {
  const { detail, isDraft, name, onName, issues, errors } = props;
  return (
    <>
      <Input aria-label={tr('workflowName')} controlSize="sm" value={name} onChange={(e) => onName(e.target.value)} className="w-auto max-w-64 min-w-24 flex-1 font-medium" />
      <span className="flex min-w-0 shrink-0 items-center gap-1.5">
        <span className={cn('inline-flex h-5 items-center rounded-xs border border-line-strong px-1.5 text-xs whitespace-nowrap text-muted', !isDraft && 'font-mono')}>
          {isDraft ? tr('draft.unsavedDraft') : `v${detail.workflow.version}`}
        </span>
        {detail.workflow.source === 'marketplace' && (
          <Badge title={tr('anUpdateFromTheMarketplace')} className="hidden xl:inline-flex">
            <Store className="size-3" /> Marketplace
          </Badge>
        )}
        {!isDraft && detail.workflow.longFlow && (
          <span className="hidden xl:inline-flex">
            <LongFlowChip />
          </span>
        )}
        <ProblemsButton issues={issues} errors={errors} onClick={props.onShowIssues} />
      </span>
    </>
  );
}

function ToolbarActions(props: ToolbarProps) {
  return (
    <>
      {props.showDraftButton && (
        <Button variant="ghost" size="sm" icon={<Sparkles className="size-4" />} onClick={props.onShowDraft}>
          {tr('draft.panelTitle')}
        </Button>
      )}
      {!props.isDraft && (
        <>
          <TopBarActions>
            <MoreActionsMenu {...props} inTopBar />
          </TopBarActions>
          <SavedWorkflowActions {...props} />
        </>
      )}
      <Button variant="primary" size="sm" icon={<Save className="size-4" />} disabled={!props.dirty} loading={props.saving} onClick={props.onSave} title={shortcutTooltip(tr('save'), 'mod+s')}>
        {tr('save')}
      </Button>
    </>
  );
}

export function EditorToolbar(props: ToolbarProps) {
  useBreadcrumbTail();
  return (
    <>
      <div data-editor-toolbar className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-line px-2 py-1.5 md:px-3">
        <div className="flex min-w-0 flex-1 basis-64 items-center gap-2">
          <Link
            to="/workflows"
            className="grid size-control-md shrink-0 place-items-center rounded-sm text-muted transition-colors hover:bg-selected hover:text-ink focus-visible:outline-2 focus-visible:outline-honey md:hidden"
            aria-label={tr('backToTheWorkflowList')}
            title={tr('backToTheWorkflowList')}
          >
            <ArrowLeft className="size-4" />
          </Link>
          <NameAndState {...props} />
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <ToolbarActions {...props} />
        </div>
      </div>
    </>
  );
}

function MoreActionsMenu({ detail, decideSupported, onLongFlow, onRunWhere, inTopBar = false }: ToolbarProps & { inTopBar?: boolean }) {
  return (
    <Menu
      align="end"
      trigger={(p) => (
        <Button {...p} variant="ghost" size={inTopBar ? 'icon' : 'icon-sm'} className="text-muted" aria-label={tr('moreActions')} title={tr('moreActions')}>
          <MoreHorizontal className="size-4" />
        </Button>
      )}
      items={[
        ...(decideSupported ? [{ label: tr('longFlow.button'), icon: <Gauge />, ...(detail.workflow.longFlow ? { hint: tr('longFlow.chip') } : {}), onSelect: onLongFlow }] : []),
        { label: tr('runWhere.button'), icon: <Laptop />, onSelect: onRunWhere },
      ]}
    />
  );
}

function SavedWorkflowActions(props: ToolbarProps) {
  const { detail, catalog, dirty, errors, onShowRuns, onRestoreVersion, onLaunch } = props;
  return (
    <>
      <Button variant="secondary" size="sm" icon={<ListChecks className="size-4" />} onClick={onShowRuns} aria-label={tr('runs')} title={tr('runs')}>
        <span className="hidden lg:inline">{tr('runs')}</span>
      </Button>
      <Menu
        align="end"
        trigger={(p) => (
          <Button {...p} variant="secondary" size="sm" icon={<History className="size-4" />} aria-label={tr('versions')} title={tr('versions')}>
            <span className="hidden lg:inline">{tr('versions')}</span>
          </Button>
        )}
        items={[
          { type: 'label', label: tr('restoreVersion') },
          ...detail.versions.map((v) => ({
            label: `v${v.version}${v.note ? `: ${v.note}` : ''}`,
            hint: formatDateTime(v.createdAt),
            onSelect: () => onRestoreVersion(v.version),
          })),
        ]}
      />
      <span className="contents md:hidden">
        <MoreActionsMenu {...props} />
      </span>
      <span className="mx-0.5 h-4 w-px bg-line" aria-hidden />
      <PublishButton
        kind="workflow"
        slug={detail.workflow.slug}
        name={detail.workflow.name}
        disabledReason={
          detail.workflow.source === 'marketplace' ? tr('thisWorkflowComesFromThe') : dirty ? tr('saveTheChangesBeforePublishing') : errors.length ? tr('fixTheErrorsBeforePublishing') : undefined
        }
        build={() => ({
          kind: 'workflow',
          slug: detail.workflow.slug,
          name: detail.workflow.name,
          description: detail.workflow.description,
          category: 'workflow',
          content: JSON.stringify(graphToWorkflowFile(detail.workflow.graph, new Map((catalog?.agents ?? []).map((a) => [a.id, a.slug]))), null, 2),
        })}
      />
      <Button
        variant="secondary"
        size="sm"
        icon={<Play className="size-4" />}
        disabled={dirty || errors.length > 0}
        aria-label={tr('run2')}
        title={dirty ? tr('saveTheChangesBeforeRunning') : errors.length ? tr('fixTheErrorsBeforeRunning') : tr('run2')}
        onClick={onLaunch}
      >
        <span className="hidden sm:inline">{tr('run2')}</span>
      </Button>
    </>
  );
}
