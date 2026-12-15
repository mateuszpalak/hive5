import { useState } from 'react';
import { Archive, Check, ChevronDown, ChevronsUpDown, FolderKanban, Plus } from 'lucide-react';
import type { Project } from '@hive/contracts';
import { cn, Menu } from '@/ui';
import { CreateProjectDialog } from '../CreateProjectDialog';
import { ArchiveProjectDialog } from '../ProjectLifecycle';
import { useSession } from '../session';
import { orgMenuItems } from '../org-menu';
import { shellMessages } from '../messages';

const TRIGGER = 'flex min-w-0 items-center rounded-sm hover:bg-selected focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none';

export function OrgProjectSwitcher() {
  const { org, orgs, projects, project, setOrg, setProject, hasRole } = useSession();
  const [creating, setCreating] = useState(false);
  const [archiving, setArchiving] = useState<Project | null>(null);
  const projectName = project?.name ?? shellMessages.t('sidebar.allProjects');
  return (
    <div className="flex h-8 min-w-0 items-center gap-1">
      {orgs.length > 1 ? (
        <Menu
          items={orgMenuItems(orgs, org, setOrg)}
          trigger={(p) => (
            <button {...p} type="button" aria-label={shellMessages.t('sidebar.org', { name: org.name })} className={cn(TRIGGER, 'h-8 flex-1 gap-1.5 px-2 text-left')}>
              <span className="min-w-0 truncate font-semibold text-ink">{org.name}</span>
              <ChevronsUpDown className="size-3.5 shrink-0 text-subtle" aria-hidden />
            </button>
          )}
        />
      ) : (
        <span data-testid="org-name" data-tauri-drag-region title={shellMessages.t('sidebar.org', { name: org.name })} className="min-w-0 flex-1 truncate px-2 font-semibold text-ink">
          {org.name}
        </span>
      )}
      <Menu
        align="end"
        items={[
          { label: shellMessages.t('sidebar.allProjects'), icon: project === null ? <Check /> : <FolderKanban />, onSelect: () => setProject(null) },
          ...(projects.length ? [{ type: 'separator' as const }] : []),
          ...projects.map((p) => ({ label: p.name, icon: p.id === project?.id ? <Check /> : <FolderKanban />, onSelect: () => setProject(p.id) })),
          { type: 'separator' as const },
          { label: shellMessages.t('sidebar.newProject'), icon: <Plus />, onSelect: () => setCreating(true) },
          ...(project && hasRole('admin') ? [{ label: shellMessages.t('sidebar.archiveProject', { name: project.name }), icon: <Archive />, onSelect: () => setArchiving(project) }] : []),
        ]}
        trigger={(p) => (
          <button {...p} type="button" aria-label={shellMessages.t('sidebar.project', { name: projectName })} className={cn(TRIGGER, 'h-7 max-w-[55%] shrink-0 gap-1 px-1.5 text-xs text-muted')}>
            <span className="min-w-0 truncate">{projectName}</span>
            <ChevronDown className="size-3 shrink-0" aria-hidden />
          </button>
        )}
      />
      <CreateProjectDialog open={creating} onClose={() => setCreating(false)} />
      <ArchiveProjectDialog project={archiving} onClose={() => setArchiving(null)} />
    </div>
  );
}
