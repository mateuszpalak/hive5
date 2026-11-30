import { useEffect, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, Check, Plus, Star, Trash2 } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, Button, Dialog, Field, Input, Select, Tabs, cn } from '@/ui';
import { useBoardMutations } from './api';
import { boardSwitcherKind, toggleRepo } from './logic';
import { useTaskRepos } from './repos';
import type { BoardView, TaskBoard } from './types';

const ALL = 'all';

/** D36: the board switcher of the Zadania header (tabs while they fit, a select beyond; hidden with one board). */
export function BoardSwitcher({ boards, value, onChange, className }: { boards: TaskBoard[]; value: BoardView | null; onChange: (view: BoardView) => void; className?: string }) {
  const kind = boardSwitcherKind(boards.length);
  if (kind === 'none') return null;
  const current = value ?? boards.find((b) => b.isDefault)?.id ?? boards[0]!.id;
  if (kind === 'tabs') {
    return <Tabs variant="pill" className={className} value={current} onChange={onChange} items={[...boards.map((b) => ({ id: b.id, label: b.name })), { id: ALL, label: 'Wszystkie tablice' }]} />;
  }
  return (
    <Select value={current} onChange={(e) => onChange(e.target.value)} controlSize="sm" className={cn('w-auto max-w-[60vw]', className)} aria-label="Tablica">
      {boards.map((b) => (
        <option key={b.id} value={b.id}>
          {b.name}
        </option>
      ))}
      <option value={ALL}>Wszystkie tablice</option>
    </Select>
  );
}

interface Draft {
  name: string;
  team: string;
}

/** Manage the project's boards: add (default columns or a copy), rename, team label, order, default, delete. */
export function BoardsDialog({ open, onClose, projectId, boards, counts }: { open: boolean; onClose: () => void; projectId: Id; boards: TaskBoard[]; counts: Record<Id, number> }) {
  const { hasRole } = useSession();
  const canDelete = hasRole('admin');
  const m = useBoardMutations(projectId);
  const [drafts, setDrafts] = useState<Record<Id, Draft>>({});
  const [newName, setNewName] = useState('');
  const [newTeam, setNewTeam] = useState('');
  const [copyFrom, setCopyFrom] = useState('');
  const [deleting, setDeleting] = useState<TaskBoard | null>(null);
  const [moveTo, setMoveTo] = useState('');
  // PLQ-453 (D36): default repositories per board, when the project has several
  const repos = useTaskRepos(projectId);

  useEffect(() => {
    if (open) setDrafts(Object.fromEntries(boards.map((b) => [b.id, { name: b.name, team: b.team ?? '' }])));
  }, [open, boards]);

  const dirty = (b: TaskBoard) => {
    const d = drafts[b.id];
    return !!d && (d.name.trim() !== b.name || (d.team.trim() || null) !== b.team);
  };
  const save = (b: TaskBoard) => {
    const d = drafts[b.id];
    if (!d?.name.trim()) return;
    m.update.mutate({ boardId: b.id, patch: { name: d.name.trim(), team: d.team.trim() || null } });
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
    if (!newName.trim()) return;
    m.create.mutate(
      { name: newName.trim(), ...(newTeam.trim() ? { team: newTeam.trim() } : {}), ...(copyFrom ? { copyColumnsFrom: copyFrom } : {}) },
      {
        onSuccess: () => {
          setNewName('');
          setNewTeam('');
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
        title="Tablice projektu"
        description="Tablica to strumień pracy, zwykle jednego zespołu, z własnymi kolumnami. Zespół to tylko etykieta: każdy w organizacji widzi każdą tablicę. Numeracja zadań jest wspólna dla projektu."
        size="lg"
        footer={
          <Button variant="ghost" onClick={onClose}>
            Zamknij
          </Button>
        }
      >
        <ul className="space-y-2">
          {boards.map((b, i) => {
            const d = drafts[b.id] ?? { name: b.name, team: b.team ?? '' };
            const set = (patch: Partial<Draft>) => setDrafts((all) => ({ ...all, [b.id]: { ...d, ...patch } }));
            return (
              <li key={b.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface-2/50 p-2 sm:flex-nowrap">
                <div className="flex shrink-0 flex-col">
                  <Button variant="ghost" size="icon-sm" aria-label="W górę" onClick={() => move(i, -1)} disabled={i === 0 || m.reorder.isPending}>
                    <ArrowUp className="size-3.5" />
                  </Button>
                  <Button variant="ghost" size="icon-sm" aria-label="W dół" onClick={() => move(i, 1)} disabled={i === boards.length - 1 || m.reorder.isPending}>
                    <ArrowDown className="size-3.5" />
                  </Button>
                </div>
                <Input value={d.name} onChange={(e) => set({ name: e.target.value })} maxLength={80} aria-label="Nazwa tablicy" className="min-w-36 flex-1" />
                <Input value={d.team} onChange={(e) => set({ team: e.target.value })} maxLength={80} placeholder="Zespół (opcjonalnie)" aria-label="Zespół" className="min-w-32 flex-1" />
                <span className="w-10 shrink-0 text-right text-xs text-subtle tabular-nums" title="Zadania">
                  {counts[b.id] ?? 0}
                </span>
                {b.isDefault ? (
                  <Badge tone="accent" className="shrink-0" title="Tu trafiają zadania bez wskazanej tablicy (Linear, automatyzacje, API)">
                    Domyślna
                  </Badge>
                ) : (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Ustaw „${b.name}” jako domyślną`}
                    title="Ustaw jako domyślną"
                    onClick={() => m.update.mutate({ boardId: b.id, patch: { isDefault: true } })}
                  >
                    <Star className="size-4" />
                  </Button>
                )}
                {dirty(b) && (
                  <Button variant="secondary" size="sm" onClick={() => save(b)} loading={m.update.isPending} disabled={!d.name.trim()}>
                    Zapisz
                  </Button>
                )}
                {canDelete && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Usuń tablicę „${b.name}”`}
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
                  <div className="flex basis-full flex-wrap items-center gap-1.5 pl-9" role="group" aria-label={`Domyślne repozytoria tablicy „${b.name}”`}>
                    <span className="mr-1 text-xs text-muted" title="Jedno = domyślne repozytorium zadań tej tablicy; kilka = spośród nich osoba wybiera przed startem agenta">
                      Repozytoria:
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

        <form onSubmit={add} className="mt-4 space-y-3 rounded-xl border border-border p-3">
          <h3 className="text-sm font-semibold">Nowa tablica</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Nazwa">{(p) => <Input {...p} value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={80} placeholder="Np. Zespół Płatności" />}</Field>
            <Field label="Zespół">{(p) => <Input {...p} value={newTeam} onChange={(e) => setNewTeam(e.target.value)} maxLength={80} placeholder="Opcjonalnie" />}</Field>
            <Field label="Kolumny" className="sm:col-span-2">
              {(p) => (
                <Select {...p} value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}>
                  <option value="">Domyślne kolumny</option>
                  {boards.map((b) => (
                    <option key={b.id} value={b.id}>
                      Skopiuj z „{b.name}”
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <Button type="submit" variant="outline" size="sm" icon={<Plus className="size-4" />} loading={m.create.isPending} disabled={!newName.trim()}>
            Dodaj tablicę
          </Button>
        </form>
      </Dialog>

      <Dialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={deleting ? `Usunąć tablicę „${deleting.name}”?` : ''}
        description="Zadania z tej tablicy przejdą na wybraną tablicę i zachowają swoje numery. Kolumny tej tablicy zostaną usunięte."
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              Anuluj
            </Button>
            <Button
              variant="danger"
              loading={m.remove.isPending}
              disabled={!target}
              onClick={() => deleting && m.remove.mutate({ boardId: deleting.id, moveTo: target }, { onSuccess: () => setDeleting(null) })}
            >
              Usuń tablicę
            </Button>
          </>
        }
      >
        {deleting && (
          <Field label={`Przenieś zadania (${counts[deleting.id] ?? 0}) do`}>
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
