import { RunnerSelect } from '@/shell';
import { DueDateField } from './DueDateField';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, Bot, Plus, Trash2, Workflow } from 'lucide-react';
import type { Actor, Id, Task, TaskPriority } from '@hive/contracts';
import { Button, Dialog, EmptyState, Field, Input, Select, Spinner, Switch, Textarea, cn } from '@/ui';
import { useAssignAgent, useAssignees, useCreateTask, useRunWorkflow, useSetColumns, useWorkflowOptions } from './api';
import { dateFromInput } from './format';
import { AssigneeSelect, LabelsInput, PrioritySelect, StatusSelect } from './pickers';
import { statusFor } from './logic';
import { RepoSelect, taskRepoRoute, useTaskRepos } from './repos';
import type { TaskBoard, TaskColumn } from './types';

// ---- create task -----------------------------------------------------------------------------

export function CreateTaskDialog({
  open,
  onClose,
  projectId,
  columns,
  initialStatus,
  labelSuggestions,
  onCreated,
  boards = [],
  boardColumns,
  initialBoardId,
}: {
  open: boolean;
  onClose: () => void;
  projectId: Id;
  /** columns of `initialBoardId` (or of the only board) */
  columns: TaskColumn[];
  initialStatus?: string | undefined;
  /** D36: the project's boards; the „Tablica” field shows when there is more than one */
  boards?: TaskBoard[];
  boardColumns?: Record<Id, TaskColumn[]> | undefined;
  initialBoardId?: Id | null | undefined;
  labelSuggestions: string[];
  onCreated?: (task: Task) => void;
}) {
  const create = useCreateTask();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [boardId, setBoardId] = useState<Id | null>(initialBoardId ?? null);
  const boardCols = (boardId && boardColumns?.[boardId]) || columns;
  const [status, setStatus] = useState(statusFor(boardCols, initialStatus));
  const [priority, setPriority] = useState<TaskPriority>('none');
  const [assignee, setAssignee] = useState<Actor | null>(null);
  const [labels, setLabels] = useState<string[]>([]);
  const [due, setDue] = useState('');
  const [workflowId, setWorkflowId] = useState('');
  const [another, setAnother] = useState(false);
  const workflows = useWorkflowOptions(projectId, open);
  // PLQ-453 (D36): optional; empty = the board's default repository or a choice before the agent starts
  const repos = useTaskRepos(projectId);
  const [repoId, setRepoId] = useState<Id | null>(null);

  useEffect(() => {
    if (!open) return;
    const board = initialBoardId ?? null;
    setBoardId(board);
    setStatus(statusFor((board && boardColumns?.[board]) || columns, initialStatus));
  }, [open, initialStatus, columns, initialBoardId, boardColumns]);

  const pickBoard = (id: Id) => {
    setBoardId(id);
    // keep the column when the other board has it too (the default columns share keys)
    setStatus((s) => statusFor(boardColumns?.[id] ?? columns, s));
  };

  const reset = () => {
    setTitle('');
    setDescription('');
    setPriority('none');
    setAssignee(null);
    setLabels([]);
    setDue('');
    setWorkflowId('');
    setRepoId(null);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    create.mutate(
      {
        projectId,
        ...(boardId ? { boardId } : {}),
        ...(repoId ? { repoId } : {}),
        title: title.trim(),
        description,
        status,
        priority,
        assignee,
        labels,
        dueAt: dateFromInput(due),
        ...(workflowId ? { startWorkflowId: workflowId } : {}),
      },
      {
        onSuccess: ({ task }) => {
          onCreated?.(task);
          reset();
          if (!another) onClose();
        },
      },
    );
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Nowe zadanie"
      size="lg"
      footer={
        <div className="flex w-full flex-wrap items-center gap-3">
          <label className="mr-auto flex items-center gap-2 text-sm text-muted">
            <Switch checked={another} onChange={setAnother} label="Dodaj kolejne" />
            Dodaj kolejne
          </label>
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" type="submit" form="create-task-form" loading={create.isPending} disabled={!title.trim()}>
            Utwórz zadanie
          </Button>
        </div>
      }
    >
      <form id="create-task-form" onSubmit={submit} className="space-y-4">
        <Field label="Tytuł">{(p) => <Input {...p} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Co trzeba zrobić?" maxLength={500} data-autofocus required />}</Field>
        <Field label="Opis" help="Obsługuje Markdown.">
          {(p) => <Textarea {...p} value={description} onChange={(e) => setDescription(e.target.value)} rows={5} placeholder="Kontekst, kryteria akceptacji, linki…" />}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          {boards.length > 1 && (
            <Field label="Tablica" className="sm:col-span-2">
              {(p) => (
                <Select {...p} value={boardId ?? boards.find((b) => b.isDefault)?.id ?? ''} onChange={(e) => pickBoard(e.target.value)}>
                  {boards.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          {repos.length > 1 && (
            <Field label="Repozytorium" className="sm:col-span-2" help="W którym repozytorium agent ma pracować nad tym zadaniem.">
              {(p) => <RepoSelect {...p} repos={repos} value={repoId} onChange={setRepoId} emptyLabel="Nie wybrano (domyślne repozytorium tablicy albo wybór przed startem agenta)" />}
            </Field>
          )}
          <Field label="Kolumna">{(p) => <StatusSelect {...p} value={status} onChange={setStatus} columns={boardCols} />}</Field>
          <Field label="Priorytet">{(p) => <PrioritySelect {...p} value={priority} onChange={setPriority} />}</Field>
          <Field label="Przypisanie">{(p) => <AssigneeSelect {...p} value={assignee} onChange={setAssignee} />}</Field>
          <Field label="Termin">{(p) => <DueDateField {...p} className="h-control-md" value={due} onChange={setDue} />}</Field>
        </div>
        <Field label="Etykiety">{(p) => <LabelsInput id={p.id} value={labels} onChange={setLabels} suggestions={labelSuggestions} />}</Field>
        {workflows.data?.available && workflows.data.workflows.length > 0 && (
          <Field label="Uruchom workflow" help="Workflow wystartuje od razu z tym zadaniem jako kontekstem.">
            {(p) => (
              <Select {...p} value={workflowId} onChange={(e) => setWorkflowId(e.target.value)}>
                <option value="">— bez workflow —</option>
                {workflows.data.workflows.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
      </form>
    </Dialog>
  );
}

// ---- columns ---------------------------------------------------------------------------------

interface DraftColumn {
  uid: string;
  key: string | null;
  name: string;
  color: string;
  isDone: boolean;
}

const COLORS = ['#9ca3af', '#2563eb', '#f59e0b', '#8b5cf6', '#16a34a', '#dc2626', '#0d9488', '#db2777'];

export function ColumnsDialog({
  open,
  onClose,
  projectId,
  boardId = null,
  boardName,
  columns,
  counts,
}: {
  open: boolean;
  onClose: () => void;
  projectId: Id;
  /** D36: the board whose columns these are (null: the default board) */
  boardId?: Id | null;
  boardName?: string | undefined;
  columns: TaskColumn[];
  counts: Record<string, number>;
}) {
  const save = useSetColumns(projectId, boardId);
  const [draft, setDraft] = useState<DraftColumn[]>([]);
  const [moveTo, setMoveTo] = useState('');

  useEffect(() => {
    if (open) setDraft(columns.map((c) => ({ uid: c.id, key: c.key, name: c.name, color: c.color ?? COLORS[0]!, isDone: c.isDone })));
  }, [open, columns]);

  const removedWithTasks = useMemo(() => {
    const kept = new Set(draft.map((d) => d.key).filter(Boolean));
    return columns.filter((c) => !kept.has(c.key) && (counts[c.key] ?? 0) > 0);
  }, [draft, columns, counts]);
  const targets = draft.filter((d) => d.key);

  const update = (uid: string, patch: Partial<DraftColumn>) => setDraft((d) => d.map((c) => (c.uid === uid ? { ...c, ...patch } : c)));
  const move = (i: number, dir: -1 | 1) =>
    setDraft((d) => {
      const j = i + dir;
      if (j < 0 || j >= d.length) return d;
      const copy = d.slice();
      [copy[i], copy[j]] = [copy[j]!, copy[i]!];
      return copy;
    });

  const valid = draft.length > 0 && draft.every((d) => d.name.trim());

  const submit = () => {
    save.mutate(
      {
        columns: draft.map((d) => ({ key: d.key, name: d.name.trim(), color: d.color, isDone: d.isDone })),
        ...(removedWithTasks.length && (moveTo || targets[0]?.key) ? { moveTo: moveTo || targets[0]!.key! } : {}),
      },
      { onSuccess: onClose },
    );
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={boardName ? `Kolumny tablicy „${boardName}”` : 'Kolumny tablicy'}
      description="Zmień nazwy, kolejność i kolory kolumn. Kolumny „zakończone” oznaczają gotowe zadania."
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" onClick={submit} loading={save.isPending} disabled={!valid}>
            Zapisz
          </Button>
        </>
      }
    >
      <ul className="space-y-2">
        {draft.map((c, i) => (
          <li key={c.uid} className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface-2/50 p-2 sm:flex-nowrap">
            <div className="flex shrink-0 flex-col">
              <Button variant="ghost" size="icon-sm" aria-label="W górę" onClick={() => move(i, -1)} disabled={i === 0}>
                <ArrowUp className="size-3.5" />
              </Button>
              <Button variant="ghost" size="icon-sm" aria-label="W dół" onClick={() => move(i, 1)} disabled={i === draft.length - 1}>
                <ArrowDown className="size-3.5" />
              </Button>
            </div>
            <div className="flex shrink-0 gap-1" role="radiogroup" aria-label="Kolor">
              {COLORS.map((col) => (
                <button
                  key={col}
                  type="button"
                  role="radio"
                  aria-checked={c.color === col}
                  aria-label={col}
                  onClick={() => update(c.uid, { color: col })}
                  className={cn('size-5 rounded-full ring-offset-2 ring-offset-surface transition', c.color === col && 'ring-2 ring-fg/60')}
                  style={{ backgroundColor: col }}
                />
              ))}
            </div>
            <Input value={c.name} onChange={(e) => update(c.uid, { name: e.target.value })} maxLength={60} aria-label="Nazwa kolumny" className="min-w-36 flex-1" />
            <label className="flex shrink-0 items-center gap-2 text-xs text-muted">
              <Switch checked={c.isDone} onChange={(v) => update(c.uid, { isDone: v })} label="Zakończone" />
              Zakończone
            </label>
            <span className="w-10 shrink-0 text-right text-xs text-subtle tabular-nums" title="Zadania">
              {c.key ? (counts[c.key] ?? 0) : '—'}
            </span>
            <Button variant="ghost" size="icon-sm" aria-label="Usuń kolumnę" onClick={() => setDraft((d) => d.filter((x) => x.uid !== c.uid))} disabled={draft.length <= 1}>
              <Trash2 className="size-4" />
            </Button>
          </li>
        ))}
      </ul>
      <Button
        className="mt-3"
        variant="outline"
        size="sm"
        icon={<Plus className="size-4" />}
        onClick={() => setDraft((d) => [...d, { uid: crypto.randomUUID(), key: null, name: 'Nowa kolumna', color: COLORS[(d.length + 1) % COLORS.length]!, isDone: false }])}
        disabled={draft.length >= 20}
      >
        Dodaj kolumnę
      </Button>
      {removedWithTasks.length > 0 && (
        <div className="mt-4 rounded-xl border border-border bg-accent-soft/40 p-3 text-sm">
          <p className="mb-2">Usuwane kolumny zawierają zadania ({removedWithTasks.map((c) => c.name).join(', ')}). Przenieś je do:</p>
          <Select value={moveTo || targets[0]?.key || ''} onChange={(e) => setMoveTo(e.target.value)} className="max-w-xs" aria-label="Kolumna docelowa">
            {targets.map((t) => (
              <option key={t.uid} value={t.key!}>
                {t.name}
              </option>
            ))}
          </Select>
        </div>
      )}
    </Dialog>
  );
}

// ---- assign agent ----------------------------------------------------------------------------

export function AssignAgentDialog({ open, onClose, task, board }: { open: boolean; onClose: () => void; task: Task; board?: TaskBoard | null }) {
  const { data, isLoading } = useAssignees();
  const assign = useAssignAgent(task);
  // PLQ-453 (D36): an agent never guesses the repository; an ambiguous start needs a choice here
  const repos = useTaskRepos(task.projectId);
  const route = taskRepoRoute(repos, task, board);
  const [repoId, setRepoId] = useState<Id | null>(null);
  const routedId = route.kind === 'resolved' ? route.repo.id : null;
  const repoChoice = repoId ?? routedId;
  const [agent, setAgent] = useState<Actor | null>(task.assignee?.kind === 'agent' ? task.assignee : null);
  const [instruction, setInstruction] = useState('');
  const [run, setRun] = useState(true);
  const [runner, setRunner] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setAgent(task.assignee?.kind === 'agent' ? task.assignee : data?.agents[0] ? { kind: 'agent', id: data.agents[0].id } : null);
      setInstruction('');
      setRun(true);
      setRepoId(null);
    }
  }, [open, task.assignee, data?.agents]);
  const needsRepo = run && route.kind === 'ambiguous' && !repoChoice;
  const candidates = route.kind === 'ambiguous' ? route.candidates : repos;

  const agents = data?.agents ?? [];
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Przypisz agentowi"
      description="Agent dostanie zadanie z pełnym kontekstem: opisem, rozmową, powiązaniami i komentarzami."
      footer={
        agents.length > 0 && (
          <>
            <Button variant="ghost" onClick={onClose}>
              Anuluj
            </Button>
            <Button
              variant="primary"
              icon={<Bot className="size-4" />}
              disabled={!agent || needsRepo}
              loading={assign.isPending}
              onClick={() =>
                agent?.kind === 'agent' &&
                assign.mutate(
                  {
                    agentId: agent.id,
                    run,
                    ...(instruction.trim() ? { instruction: instruction.trim() } : {}),
                    ...(run && runner ? { runnerTarget: runner } : {}),
                    // only a choice made here; the routed repository needs no override
                    ...(repoId && repoId !== routedId ? { repoId } : {}),
                  },
                  { onSuccess: onClose },
                )
              }
            >
              {run ? 'Przypisz i uruchom' : 'Przypisz'}
            </Button>
          </>
        )
      }
    >
      {isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : agents.length === 0 ? (
        <EmptyState
          icon={<Bot />}
          title="Brak agentów"
          description={data?.agentsAvailable === false ? 'Moduł agentów nie jest jeszcze dostępny.' : 'Dodaj agenta w Marketplace lub utwórz własnego.'}
        />
      ) : (
        <div className="space-y-4">
          <Field label="Agent">{(p) => <AssigneeSelect {...p} value={agent} onChange={(a) => setAgent(a)} agentsOnly />}</Field>
          <Field label="Dodatkowa instrukcja" help="Opcjonalnie — np. ograniczenia, oczekiwany rezultat.">
            {(p) => <Textarea {...p} value={instruction} onChange={(e) => setInstruction(e.target.value)} rows={4} placeholder="Np. zacznij od testu, który odtwarza błąd." />}
          </Field>
          <label className="flex items-center gap-3 text-sm">
            <Switch checked={run} onChange={setRun} label="Uruchom od razu" />
            Uruchom agenta od razu (w imieniu Twojego konta AI)
          </label>
          {repos.length > 1 && (
            <Field
              label="Repozytorium"
              help={
                route.kind === 'ambiguous'
                  ? 'Projekt ma kilka repozytoriów, a zadanie nie wskazuje jednego. Wybór zapisze się w zadaniu.'
                  : route.kind === 'resolved' && route.via === 'board'
                    ? 'Domyślne repozytorium tablicy. Inny wybór zapisze się w zadaniu.'
                    : 'Agent utworzy worktree w tym repozytorium.'
              }
            >
              {(p) => <RepoSelect {...p} repos={candidates.length ? candidates : repos} value={repoChoice} onChange={setRepoId} />}
            </Field>
          )}
          {run && <Field label="Gdzie uruchomić">{(p) => <RunnerSelect {...p} value={runner} onChange={setRunner} defaultLabel="Domyślnie (ustawienie agenta)" />}</Field>}
        </div>
      )}
    </Dialog>
  );
}

// ---- run workflow ----------------------------------------------------------------------------

export function RunWorkflowDialog({ open, onClose, task }: { open: boolean; onClose: () => void; task: Task }) {
  const workflows = useWorkflowOptions(task.projectId, open);
  const run = useRunWorkflow(task);
  const [selected, setSelected] = useState('');
  const list = workflows.data?.workflows ?? [];

  useEffect(() => {
    if (open) setSelected(list[0]?.id ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, list.length]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Uruchom workflow"
      description="Przebieg dostanie zadanie (tytuł, opis, etykiety, transkrypt rozmowy) jako kontekst."
      footer={
        list.length > 0 && (
          <>
            <Button variant="ghost" onClick={onClose}>
              Anuluj
            </Button>
            <Button variant="primary" icon={<Workflow className="size-4" />} disabled={!selected} loading={run.isPending} onClick={() => run.mutate(selected, { onSuccess: onClose })}>
              Uruchom
            </Button>
          </>
        )
      }
    >
      {workflows.isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : list.length === 0 ? (
        <EmptyState
          icon={<Workflow />}
          title="Brak workflow"
          description={workflows.data?.available === false ? 'Moduł workflow nie jest jeszcze dostępny.' : 'Utwórz workflow albo zainstaluj go z Marketplace.'}
        />
      ) : (
        <ul className="space-y-2" role="radiogroup" aria-label="Workflow">
          {list.map((w) => (
            <li key={w.id}>
              <button
                type="button"
                role="radio"
                aria-checked={selected === w.id}
                onClick={() => setSelected(w.id)}
                className={cn(
                  'flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors',
                  selected === w.id ? 'border-accent bg-accent-soft/40' : 'border-border hover:bg-surface-2',
                )}
              >
                <Workflow className="mt-0.5 size-4 shrink-0 text-muted" />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{w.name}</span>
                  {w.description && <span className="mt-0.5 block text-xs text-muted">{w.description}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
