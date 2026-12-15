import { useState } from 'react';
import { Archive, Check, ChevronDown, FolderKanban, Plus } from 'lucide-react';
import type { Project } from '@hive/contracts';
import { cn, Menu } from '@/ui';
import { CreateProjectDialog } from '../CreateProjectDialog';
import { ArchiveProjectDialog } from '../ProjectLifecycle';
import { useSession } from '../session';
import { shellMessages } from '../messages';

const TRIGGER = 'flex min-w-0 items-center rounded-sm hover:bg-selected focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none';

export function OrgProjectSwitcher() {
  const { projects, project, setProject, hasRole } = useSession();
  const [creating, setCreating] = useState(false);
  const [archiving, setArchiving] = useState<Project | null>(null);
  const projectName = project?.name ?? shellMessages.t('sidebar.allProjects');
  return (
    <div className="flex h-8 min-w-0 items-center gap-1">
      <span data-testid="app-brand" data-tauri-drag-region className="flex min-w-0 flex-1 items-center gap-2 px-2">
        <img src="/favicon.svg" alt="" draggable={false} className="size-5 shrink-0 rounded-[5px]" />
        <span className="truncate font-semibold text-ink">Hive5</span>
      </span>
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
