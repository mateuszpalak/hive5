import { useState } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { FolderKanban, Plus } from 'lucide-react';
import { CreateProjectDialog, SidebarAddButton, SidebarHeading, SidebarItem, useSession } from '@/shell';

/** The Zadania section sidebar: the org's projects — picking one opens its board (and makes it the session project). */
export function ProjectsSection() {
  const { project, projects, setProject, hasRole } = useSession();
  const navigate = useNavigate();
  const onBoard = useRouterState({ select: (s) => s.location.pathname === '/tasks' || s.location.pathname.startsWith('/tasks/') });
  const [creating, setCreating] = useState(false);
  const canCreate = hasRole('admin');
  // the board falls back to the first project while none is picked (TasksPage)
  const current = project?.id ?? projects[0]?.id ?? null;
  return (
    <div>
      <SidebarHeading action={canCreate ? <SidebarAddButton label="Nowy projekt" onClick={() => setCreating(true)} /> : undefined}>Projekty</SidebarHeading>
      <div className="space-y-px">
        {projects.length === 0 &&
          (canCreate ? (
            <SidebarItem icon={<Plus />} label="Utwórz pierwszy projekt" muted onClick={() => setCreating(true)} />
          ) : (
            <p className="px-2 py-1 text-sm text-sidebar-muted">Brak projektów</p>
          ))}
        {projects.map((p) => (
          <SidebarItem
            key={p.id}
            active={onBoard && p.id === current}
            icon={<FolderKanban />}
            label={p.name}
            onClick={() => {
              setProject(p.id);
              void navigate({ to: '/tasks' });
            }}
          />
        ))}
      </div>
      {canCreate && <CreateProjectDialog open={creating} onClose={() => setCreating(false)} />}
    </div>
  );
}
