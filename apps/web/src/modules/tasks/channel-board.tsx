import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KanbanSquare } from 'lucide-react';
import type { ChannelBoard, Id, Project, TaskBoard } from '@hive/contracts';
import { api, useServerCapability, useSession, useWsEvent, type ChannelSlotProps } from '@/shell';
import { Badge, Disclosure, Field, Select, toast } from '@/ui';

export interface ChannelBoardResponse {
  channelBoard: ChannelBoard | null;
  canManage: boolean;
}

export const channelBoardKeys = {
  channel: (channelId: Id) => ['tasks', 'channel-board', channelId] as const,
  projectBoards: (projectId: Id) => ['tasks', 'project-boards', projectId] as const,
};

/**
 * Which project's boards the picker lists: the channel's project when it has one, else the
 * project of the channel's current default board, else the person's current project, else the
 * first project.
 */
export function channelBoardProject(input: {
  channelProjectId: Id | null | undefined;
  channelBoard: ChannelBoard | null | undefined;
  currentProjectId: Id | null | undefined;
  projects: Pick<Project, 'id'>[];
}): Id | null {
  if (input.channelProjectId) return input.channelProjectId;
  if (input.channelBoard) return input.channelBoard.projectId;
  if (input.currentProjectId && input.projects.some((p) => p.id === input.currentProjectId)) return input.currentProjectId;
  return input.projects[0]?.id ?? null;
}

/** `channel.options`: „Domyślna tablica”, where tasks created from the channel's messages land (PLQ-459, D36). */
export function ChannelBoardOptions({ channelId, archived, projectId: channelProjectId }: ChannelSlotProps) {
  const supported = useServerCapability('channel-boards') === true;
  const { projects, project: current } = useSession();
  const qc = useQueryClient();
  const enabled = supported && !archived;
  const key = channelBoardKeys.channel(channelId);
  const query = useQuery({ queryKey: key, queryFn: () => api.get<ChannelBoardResponse>(`/api/tasks/channels/${channelId}/board`), enabled, staleTime: 30_000 });
  useWsEvent(
    'task.channel_board.updated',
    ({ channelId: changed, board }) => {
      if (changed === channelId) qc.setQueryData<ChannelBoardResponse>(key, (prev) => (prev ? { ...prev, channelBoard: board } : prev));
    },
    enabled,
  );
  const channelBoard = query.data?.channelBoard ?? null;
  const canManage = query.data?.canManage ?? false;
  const active = projects.filter((p) => !p.archivedAt);
  const initial = channelBoardProject({ channelProjectId, channelBoard, currentProjectId: current?.id, projects: active });
  const [pickedProject, setPickedProject] = useState<Id | null>(initial);
  useEffect(() => setPickedProject(initial), [initial]);
  const boardsProject = channelProjectId ?? pickedProject;
  const boards = useQuery({
    queryKey: channelBoardKeys.projectBoards(boardsProject ?? 'none'),
    queryFn: () => api.get<{ boards: TaskBoard[] }>(`/api/tasks/projects/${boardsProject}/boards`),
    enabled: enabled && canManage && Boolean(boardsProject),
    staleTime: 30_000,
  });
  const save = useMutation({
    mutationFn: (boardId: Id | null) => api.put<ChannelBoardResponse>(`/api/tasks/channels/${channelId}/board`, { boardId }),
    onSuccess: (res) => {
      qc.setQueryData(key, res);
      toast.success(res.channelBoard ? `Nowe zadania z kanału trafią na tablicę „${res.channelBoard.boardName}”` : 'Kanał nie ma już domyślnej tablicy');
    },
    onError: (err) => toast.error('Nie udało się zapisać domyślnej tablicy', { description: (err as Error).message }),
  });

  if (!enabled || query.isError) return null;
  const projectName = channelBoard ? projects.find((p) => p.id === channelBoard.projectId)?.name : undefined;
  const trailing = channelBoard ? (
    <Badge tone="neutral">
      <KanbanSquare aria-hidden />
      {channelBoard.boardName}
    </Badge>
  ) : (
    'Domyślnie'
  );
  return (
    <Disclosure title="Domyślna tablica" trailing={trailing} storageKey="chat.options.board">
      <div className="space-y-3">
        <p className="text-xs text-muted">Zadanie utworzone z wiadomości w tym kanale trafi na tę tablicę bez wybierania. Bez ustawienia trafia na tablicę domyślną projektu.</p>
        {!canManage ? (
          <p className="text-sm">{channelBoard ? `${channelBoard.boardName}${projectName ? ` (${projectName})` : ''}` : 'Tablica domyślna projektu'}</p>
        ) : (
          <>
            {!channelProjectId && active.length > 1 && (
              <Field label="Projekt">
                {(p) => (
                  <Select {...p} controlSize="sm" value={pickedProject ?? ''} onChange={(e) => setPickedProject(e.target.value || null)}>
                    {active.map((pr) => (
                      <option key={pr.id} value={pr.id}>
                        {pr.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            )}
            <Field label="Tablica">
              {(p) => (
                <Select
                  {...p}
                  controlSize="sm"
                  value={channelBoard && channelBoard.projectId === boardsProject ? channelBoard.boardId : ''}
                  disabled={save.isPending || boards.isLoading || !boardsProject}
                  onChange={(e) => save.mutate(e.target.value || null)}
                >
                  <option value="">Tablica domyślna projektu</option>
                  {(boards.data?.boards ?? []).map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {channelBoard && channelBoard.projectId !== boardsProject && (
              <p className="text-xs text-muted">
                Teraz: {channelBoard.boardName}
                {projectName ? ` (${projectName})` : ''}.
              </p>
            )}
          </>
        )}
      </div>
    </Disclosure>
  );
}
