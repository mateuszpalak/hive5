import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ListTodo } from 'lucide-react';
import type { Actor, TaskPriority } from '@hive/contracts';
import { useServerCapability, useSession } from '@/shell';
import { Button, Dialog, EmptyState, Field, Input, Select, Switch, Textarea, toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import { stripMarkup } from '../mentions';
import type { ChannelSummary, ChatMessage } from '../types';
import { defaultTaskBoard, defaultTaskProject } from './task-board';
import { TranscriptPreview } from './TranscriptPreview';
import { chatDialogMessages } from './messages';

const { t: tr } = chatDialogMessages;

const PRIORITIES: TaskPriority[] = ['none', 'low', 'medium', 'high', 'urgent'];

export function defaultTitle(body: string): string {
  const line =
    stripMarkup(body)
      .split('\n')
      .map((l) => l.replace(/^[#>*\-\s]+/, '').trim())
      .find(Boolean) ?? '';
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** "Create a task from the conversation": the task gets the message/thread transcript as context. */
export function CreateTaskDialog({ message, channel, onClose }: { message: ChatMessage | null; channel: ChannelSummary | undefined; onClose: () => void }) {
  const { org, projects, project, settings } = useSession();
  const boardsSupported = useServerCapability('task-boards') === true;
  const channelBoardsSupported = useServerCapability('channel-boards') === true;
  const navigate = useNavigate();
  const open = message !== null;
  const hasThread = !!message && (message.threadId !== null || message.replyCount > 0);
  const [includeThread, setIncludeThread] = useState(true);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [projectId, setProjectId] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('none');
  const [handoff, setHandoff] = useState('');
  // PLQ-459 (D36): '' = not chosen yet (filled with the channel's board, the last board or the default board)
  const [boardId, setBoardId] = useState('');
  const [projectTouched, setProjectTouched] = useState(false);
  const [boardTouched, setBoardTouched] = useState(false);

  const channelId = channel?.id ?? message?.channelId ?? '';
  const channelBoard = useQuery({
    queryKey: chatKeys.channelBoard(org.id, channelId),
    queryFn: () => chatApi.taskBoards({ channelId }),
    enabled: open && channelBoardsSupported && Boolean(channelId),
    staleTime: 30_000,
  });
  const boards = useQuery({
    queryKey: chatKeys.taskBoards(org.id, projectId),
    queryFn: () => chatApi.taskBoards({ projectId }),
    enabled: open && boardsSupported && channelBoardsSupported && Boolean(projectId),
    staleTime: 30_000,
  });
  const boardOptions = boards.data?.boards ?? [];
  const linked = channelBoard.data?.channelBoard ?? null;

  useEffect(() => {
    if (!message) return;
    setIncludeThread(true);
    setTitle(defaultTitle(message.body));
    setDescription('');
    setPriority('none');
    setHandoff('');
    setBoardId('');
    setProjectTouched(false);
    setBoardTouched(false);
    setProjectId(defaultTaskProject({ channelProjectId: channel?.projectId, channelBoard: linked, currentProjectId: project?.id, projectIds: projects.map((p) => p.id) }));
  }, [message?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // the channel's board arrived after the dialog opened: start in its project (channels without a project)
  useEffect(() => {
    if (!open || projectTouched || !linked || channel?.projectId) return;
    if (projects.some((p) => p.id === linked.projectId)) setProjectId(linked.projectId);
  }, [open, projectTouched, linked?.boardId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || boardTouched) return;
    setBoardId(defaultTaskBoard({ projectId, boards: boardOptions, channelBoard: linked, lastBoard: settings.tasks?.lastBoard?.[projectId] }) ?? '');
    // boardTouched is a dependency: reopening resets it after this effect already ran with the old value
  }, [open, boardTouched, projectId, boards.data, linked?.boardId]); // eslint-disable-line react-hooks/exhaustive-deps

  const options = useQuery({ queryKey: chatKeys.taskOptions(org.id), queryFn: chatApi.taskOptions, enabled: open, staleTime: 60_000 });
  const transcript = useQuery({
    queryKey: chatKeys.transcript(message?.id ?? '', includeThread && hasThread),
    queryFn: () => chatApi.transcript(message!.id, includeThread && hasThread),
    enabled: open,
  });

  const create = useMutation({
    mutationFn: () => {
      const [kind, id] = handoff.split(':') as ['agent' | 'workflow' | '', string];
      const assignee: Actor | null = kind === 'agent' && id ? { kind: 'agent', id } : null;
      const board = boardOptions.some((b) => b.id === boardId) ? boardId : '';
      return chatApi.createTask(message!.id, {
        projectId,
        ...(board ? { boardId: board } : {}),
        title: title.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        includeThread: includeThread && hasThread,
        ...(priority !== 'none' ? { priority } : {}),
        ...(assignee ? { assignee } : {}),
        ...(kind === 'workflow' && id ? { startWorkflowId: id } : {}),
      });
    },
    onSuccess: (task) => {
      toast.success(tr('task.created', { number: task.number }), {
        description: task.title,
        action: { label: tr('show'), onClick: () => void navigate({ to: '/tasks/$taskId', params: { taskId: task.id } }) },
      });
      onClose();
    },
    onError: (err) => toast.error(tr('task.failed'), { description: (err as Error).message }),
  });

  const agents = options.data?.agents ?? [];
  const workflows = options.data?.workflows ?? [];
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title={tr('task.title')}
      description={tr('task.description')}
      footer={
        projects.length > 0 && (
          <>
            <Button variant="ghost" onClick={onClose}>
              {tr('cancel')}
            </Button>
            <Button variant="primary" loading={create.isPending} disabled={!title.trim() || !projectId} onClick={() => create.mutate()}>
              {tr('task.submit')}
            </Button>
          </>
        )
      }
    >
      {projects.length === 0 ? (
        <EmptyState icon={<ListTodo />} title={tr('task.noProjects')} description={tr('task.noProjectsHint')} />
      ) : (
        <div className="space-y-4">
          <Field label={tr('title')}>{(p) => <Input {...p} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} data-autofocus />}</Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={tr('project')}>
              {(p) => (
                <Select
                  {...p}
                  value={projectId}
                  onChange={(e) => {
                    setProjectId(e.target.value);
                    setProjectTouched(true);
                    setBoardTouched(false);
                  }}
                >
                  {projects.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={tr('task.priority')}>
              {(p) => (
                <Select {...p} value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)}>
                  {PRIORITIES.map((x) => (
                    <option key={x} value={x}>
                      {tr(`priority.${x}`)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          {boardOptions.length > 1 && (
            <Field label={tr('task.board')} help={linked && linked.projectId === projectId && boardId === linked.boardId ? tr('task.defaultBoard') : undefined}>
              {(p) => (
                <Select
                  {...p}
                  value={boardId}
                  onChange={(e) => {
                    setBoardId(e.target.value);
                    setBoardTouched(true);
                  }}
                >
                  {boardOptions.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <Field label={tr('task.handoff')} help={agents.length + workflows.length === 0 ? tr('task.noHandoff') : tr('task.handoffHint')}>
            {(p) => (
              <Select {...p} value={handoff} onChange={(e) => setHandoff(e.target.value)} disabled={agents.length + workflows.length === 0}>
                <option value="">{tr('task.dontAssign')}</option>
                {agents.length > 0 && (
                  <optgroup label={tr('task.agents')}>
                    {agents.map((a) => (
                      <option key={a.id} value={`agent:${a.id}`}>
                        {a.name}
                      </option>
                    ))}
                  </optgroup>
                )}
                {workflows.length > 0 && (
                  <optgroup label={tr('task.workflows')}>
                    {workflows.map((w) => (
                      <option key={w.id} value={`workflow:${w.id}`}>
                        {w.name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </Select>
            )}
          </Field>
          <Field label={tr('task.descriptionField')}>
            {(p) => <Textarea {...p} value={description} rows={3} onChange={(e) => setDescription(e.target.value)} placeholder={tr('task.descriptionPlaceholder')} />}
          </Field>
          {hasThread && (
            <label className="flex items-center justify-between gap-3 rounded-xl border border-border px-3 py-2.5 text-sm">
              <span>
                <span className="font-medium">{tr('includeThread')}</span>
                <span className="block text-xs text-muted">{tr('includeThreadHint')}</span>
              </span>
              <Switch checked={includeThread} onChange={setIncludeThread} label={tr('includeThread')} />
            </label>
          )}
          <TranscriptPreview loading={transcript.isLoading} markdown={transcript.data?.markdown} count={transcript.data?.messages.length} />
        </div>
      )}
    </Dialog>
  );
}
