import { useEffect } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { FolderKanban, KanbanSquare, Layers } from 'lucide-react';
import { ApiError, SidebarItem, SidebarNavGroup, useSession } from '@/shell';
import { useBoard } from './api';
import { pickView } from './logic';
import { useRememberedBoard } from './view';
import { allTasksMessages } from './all-tasks.messages';
import { tasksMessages } from './messages';

const { t } = tasksMessages;

export function BoardsSection() {
  const { project, projects, setProject } = useSession();
  const projectId = project?.id ?? null;
  const navigate = useNavigate();
  const onBoard = useRouterState({ select: (s) => s.location.pathname === '/tasks' || s.location.pathname.startsWith('/tasks/') });
  const { remembered, setView } = useRememberedBoard(projectId);
  const board = useBoard(projectId, remembered ?? null);
  const boards = board.data?.boards;
  const stale = remembered !== undefined && board.error instanceof ApiError && board.error.status === 404;
  useEffect(() => {
    if (stale) setView(null);
  }, [stale, setView]);

  if (!projectId && projects.length === 0) return <p className="px-2 py-1 text-sm text-sidebar-muted">{t('noProjects')}</p>;
  if (!projectId) {
    const openProject = (id: string) => {
      setProject(id);
      if (!onBoard) void navigate({ to: '/tasks' });
    };
    return (
      <SidebarNavGroup label={allTasksMessages.t('projects')}>
        {projects.map((p) => (
          <SidebarItem key={p.id} icon={<FolderKanban />} label={p.name} onClick={() => openProject(p.id)} />
        ))}
      </SidebarNavGroup>
    );
  }
  if (!boards || boards.length === 0) return null;

  const view = pickView(boards, remembered);
  const shown = board.data?.board === null ? 'all' : (board.data?.board?.id ?? view ?? boards.find((b) => b.isDefault)?.id);
  const open = (next: string) => {
    setView(next);
    if (!onBoard) void navigate({ to: '/tasks' });
  };
  return (
    <SidebarNavGroup label={project?.name ? t('boardsIn', { project: project.name }) : t('boards')}>
      {boards.map((b) => (
        <SidebarItem key={b.id} active={onBoard && shown === b.id} icon={<KanbanSquare />} label={b.name} onClick={() => open(b.id)} />
      ))}
      {boards.length > 1 && <SidebarItem active={onBoard && shown === 'all'} icon={<Layers />} label={t('allBoards')} onClick={() => open('all')} />}
    </SidebarNavGroup>
  );
}
