import { useEffect, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, Check, Plus, Star, Trash2 } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { useServerCapability, useSession } from '@/shell';
import { Badge, Button, Dialog, Field, Input, Select, Tabs, cn } from '@/ui';
import { useBoardMutations } from './api';
import { boardSwitcherKind, toggleRepo } from './logic';
import { useTaskRepos } from './repos';
import type { BoardView, TaskBoard } from './types';
import { tasksMessages } from './messages';

const { t: tr } = tasksMessages;

const ALL = 'all';

/** D36: the board switcher of the Zadania header (tabs while they fit, a select beyond; hidden with one board). */
export function BoardSwitcher({ boards, value, onChange, className }: { boards: TaskBoard[]; value: BoardView | null; onChange: (view: BoardView) => void; className?: string }) {
  const kind = boardSwitcherKind(boards.length);
  if (kind === 'none') return null;
  const current = value ?? boards.find((b) => b.isDefault)?.id ?? boards[0]!.id;
  if (kind === 'tabs') {
    return <Tabs variant="pill" className={className} value={current} onChange={onChange} items={[...boards.map((b) => ({ id: b.id, label: b.name })), { id: ALL, label: tr('allBoards') }]} />;
  }
  return (
    <Select value={current} onChange={(e) => onChange(e.target.value)} controlSize="sm" className={cn('w-auto max-w-[60vw]', className)} aria-label={tr('board2')}>
      {boards.map((b) => (
        <option key={b.id} value={b.id}>
          {b.name}
        </option>
      ))}
      <option value={ALL}>{tr('allBoards')}</option>
    </Select>
  );
}

interface Draft {
  name: string;
  team: string;
  /** PLQ-456: Linear team key or id, '' = none */
  linearTeam: string;
}

export const LINEAR_TEAM_RE = /^[A-Za-z0-9_-]{1,64}$/;

const draftOf = (b: TaskBoard): Draft => ({ name: b.name, team: b.team ?? '', linearTeam: b.linearTeam ?? '' });

/** PATCH body with only the changed text fields of a board row. */
export function boardPatch(b: TaskBoard, d: Draft, withLinear: boolean): { name?: string; team?: string | null; linearTeam?: string | null } {
  const out: { name?: string; team?: string | null; linearTeam?: string | null } = {};
  if (d.name.trim() !== b.name) out.name = d.name.trim();
  if ((d.team.trim() || null) !== b.team) out.team = d.team.trim() || null;
  if (withLinear && (d.linearTeam.trim() || null) !== (b.linearTeam ?? null)) out.linearTeam = d.linearTeam.trim() || null;
  return out;
}

/** Manage the project's boards: add (default columns or a copy), rename, team label, order, default, delete. */
export function BoardsDialog({ open, onClose, projectId, boards, counts }: { open: boolean; onClose: () => void; projectId: Id; boards: TaskBoard[]; counts: Record<Id, number> }) {
  const { hasRole } = useSession();
  const canDelete = hasRole('admin');
  const m = useBoardMutations(projectId);
  const [drafts, setDrafts] = useState<Record<Id, Draft>>({});
  const [newName, setNewName] = useState('');
  const [newTeam, setNewTeam] = useState('');
  const [newLinear, setNewLinear] = useState('');
  // PLQ-456 (D36): a Linear team per board, when the server supports it
  const linear = useServerCapability('linear-boards') === true;
  const [copyFrom, setCopyFrom] = useState('');
  const [deleting, setDeleting] = useState<TaskBoard | null>(null);
  const [moveTo, setMoveTo] = useState('');
  // PLQ-453 (D36): default repositories per board, when the project has several
  const repos = useTaskRepos(projectId);

  useEffect(() => {
    if (open) setDrafts(Object.fromEntries(boards.map((b) => [b.id, draftOf(b)])));
  }, [open, boards]);

  const dirty = (b: TaskBoard) => {
    const d = drafts[b.id];
    return !!d && Object.keys(boardPatch(b, d, linear)).length > 0;
  };
  const invalidLinear = (v: string) => v.trim() !== '' && !LINEAR_TEAM_RE.test(v.trim());
  const save = (b: TaskBoard) => {
    const d = drafts[b.id];
    if (!d?.name.trim() || invalidLinear(d.linearTeam)) return;
    m.update.mutate({ boardId: b.id, patch: boardPatch(b, d, linear) });
  };
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= boards.length) return;
    const ids = boards.map((b) => b.id);
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    m.reorder.mutate(ids);
  };
  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || invalidLinear(newLinear)) return;
    m.create.mutate(
      {
        name: newName.trim(),
        ...(newTeam.trim() ? { team: newTeam.trim() } : {}),
        ...(linear && newLinear.trim() ? { linearTeam: newLinear.trim() } : {}),
        ...(copyFrom ? { copyColumnsFrom: copyFrom } : {}),
      },
      {
        onSuccess: () => {
          setNewName('');
          setNewTeam('');
          setNewLinear('');
          setCopyFrom('');
        },
      },
    );
  };
  const others = deleting ? boards.filter((b) => b.id !== deleting.id) : [];
  const target = moveTo || others.find((b) => b.isDefault)?.id || others[0]?.id || '';

  return (
    <>
      <Dialog
        open={open && !deleting}
        onClose={onClose}
        title={tr('projectBoards')}
        description={tr('aBoardIsAStream')}
        size="lg"
        footer={
          <Button variant="ghost" onClick={onClose}>
            {tr('close')}
          </Button>
        }
      >
        {/* D69: one grouped list, rows split by hairlines, no card per board */}
        <ul className="divide-y divide-border-faint rounded-xl bg-fill">
          {boards.map((b, i) => {
            const d = drafts[b.id] ?? draftOf(b);
            const set = (patch: Partial<Draft>) => setDrafts((all) => ({ ...all, [b.id]: { ...d, ...patch } }));
            return (
              <li key={b.id} className="flex flex-wrap items-center gap-2 px-2 py-2 sm:flex-nowrap">
                <div className="flex shrink-0 flex-col">
                  <Button variant="ghost" size="icon-sm" aria-label={tr('moveUp')} onClick={() => move(i, -1)} disabled={i === 0 || m.reorder.isPending}>
                    <ArrowUp className="size-3.5" />
                  </Button>
                  <Button variant="ghost" size="icon-sm" aria-label={tr('moveDown')} onClick={() => move(i, 1)} disabled={i === boards.length - 1 || m.reorder.isPending}>
                    <ArrowDown className="size-3.5" />
                  </Button>
                </div>
                <Input value={d.name} onChange={(e) => set({ name: e.target.value })} maxLength={80} aria-label={tr('boardName')} className="min-w-36 flex-1" />
                <Input value={d.team} onChange={(e) => set({ team: e.target.value })} maxLength={80} placeholder={tr('teamOptional')} aria-label={tr('team')} className="min-w-32 flex-1" />
                {linear && (
                  <Input
                    value={d.linearTeam}
                    onChange={(e) => set({ linearTeam: e.target.value })}
                    maxLength={64}
                    placeholder={tr('linearTeam')}
                    aria-label={tr('linearTeamOfTheBoard', { name: b.name })}
                    aria-invalid={invalidLinear(d.linearTeam) || undefined}
                    title={tr('keyEGEngOr')}
                    className="w-32 shrink-0"
                    autoComplete="off"
                  />
                )}
                <span className="w-10 shrink-0 text-right text-xs text-subtle tabular-nums" title={tr('tasks')}>
                  {counts[b.id] ?? 0}
                </span>
                {b.isDefault ? (
                  <Badge tone="accent" className="shrink-0" title={tr('tasksWithoutABoardLand')}>
                    {tr('default')}
                  </Badge>
                ) : (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={tr('makeTheDefault', { name: b.name })}
                    title={tr('makeDefault')}
                    onClick={() => m.update.mutate({ boardId: b.id, patch: { isDefault: true } })}
                  >
                    <Star className="size-4" />
                  </Button>
                )}
                {dirty(b) && (
                  <Button variant="secondary" size="sm" onClick={() => save(b)} loading={m.update.isPending} disabled={!d.name.trim() || invalidLinear(d.linearTeam)}>
                    {tr('save')}
                  </Button>
                )}
                {canDelete && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={tr('deleteTheBoard', { name: b.name })}
                    onClick={() => {
                      setMoveTo('');
                      setDeleting(b);
                    }}
                    disabled={boards.length <= 1}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                )}
                {repos.length > 1 && (
                  <div className="flex basis-full flex-wrap items-center gap-1.5 pl-9" role="group" aria-label={tr('defaultRepositoriesOfTheBoard', { name: b.name })}>
                    <span className="mr-1 text-xs text-muted" title={tr('oneTheDefaultRepositoryFor')}>
                      {tr('repositories')}
                    </span>
                    {repos.map((r) => {
                      const on = b.defaultRepoIds.includes(r.id);
                      return (
                        <Button
                          key={r.id}
                          variant={on ? 'secondary' : 'ghost'}
                          size="sm"
                          aria-pressed={on}
                          icon={on ? <Check className="size-3.5" /> : undefined}
                          disabled={m.update.isPending}
                          onClick={() =>
                            m.update.mutate({
                              boardId: b.id,
                              // ids of deleted repositories are dropped, never sent back
                              patch: {
                                defaultRepoIds: toggleRepo(
                                  b.defaultRepoIds.filter((id) => repos.some((x) => x.id === id)),
                                  r.id,
                                ),
                              },
                            })
                          }
                        >
                          {r.name}
                        </Button>
                      );
                    })}
                  </div>
                )}
              </li>
            );
          })}
        </ul>

        <form onSubmit={add} className="mt-6 space-y-3 rounded-xl bg-fill p-4">
          <h3 className="text-sm font-semibold">{tr('newBoard')}</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={tr('name')}>{(p) => <Input {...p} value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={80} placeholder={tr('eGPaymentsTeam')} />}</Field>
            <Field label={tr('team')}>{(p) => <Input {...p} value={newTeam} onChange={(e) => setNewTeam(e.target.value)} maxLength={80} placeholder={tr('optional')} />}</Field>
            {linear && (
              <Field label={tr('linearTeam')} className="sm:col-span-2" help={tr('keyEGEngOr2')} error={invalidLinear(newLinear) ? tr('lettersDigitsAndOnly') : undefined}>
                {(p) => <Input {...p} value={newLinear} onChange={(e) => setNewLinear(e.target.value)} maxLength={64} placeholder={tr('optionalEGEng')} autoComplete="off" />}
              </Field>
            )}
            <Field label={tr('columns')} className="sm:col-span-2">
              {(p) => (
                <Select {...p} value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}>
                  <option value="">{tr('defaultColumns')}</option>
                  {boards.map((b) => (
                    <option key={b.id} value={b.id}>
                      {tr('copyFrom', { name: b.name })}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <Button type="submit" variant="outline" size="sm" icon={<Plus className="size-4" />} loading={m.create.isPending} disabled={!newName.trim() || invalidLinear(newLinear)}>
            {tr('addBoard')}
          </Button>
        </form>
      </Dialog>

      <Dialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={deleting ? tr('deleteTheBoard2', { name: deleting.name }) : ''}
        description={tr('tasksFromThisBoardMove')}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              {tr('cancel')}
            </Button>
            <Button
              variant="danger"
              loading={m.remove.isPending}
              disabled={!target}
              onClick={() => deleting && m.remove.mutate({ boardId: deleting.id, moveTo: target }, { onSuccess: () => setDeleting(null) })}
            >
              {tr('deleteBoard')}
            </Button>
          </>
        }
      >
        {deleting && (
          <Field label={tr('moveTasksTo', { value: counts[deleting.id] ?? 0 })}>
            {(p) => (
              <Select {...p} value={target} onChange={(e) => setMoveTo(e.target.value)}>
                {others.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
      </Dialog>
    </>
  );
}
