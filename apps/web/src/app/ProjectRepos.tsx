import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GitBranch, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { PROJECT_REPO_ROLES, type Project, type ProjectRepo, type ProjectReposResponse, type ProjectRepoSourceKind } from '@hive/contracts';
import { api } from '@/lib/api';
import { useWsEvent } from '@/lib/hooks';
import { Badge, Button, ConfirmDialog, Field, Input, Select, Spinner, Textarea, toast } from '@/ui';
import {
  createRepoBody,
  EMPTY_REPO_DRAFT,
  nameFromSource,
  projectRepoKeys,
  REPO_ROLE_LABEL,
  REPO_SOURCE_LABEL,
  repoDraftErrors,
  repoDraftOf,
  repoSummary,
  updateRepoBody,
  type RepoDraft,
} from './project-repos';
import { useSession } from './session';
import { useServerCapability } from '@/lib/server-contract';

type Editing = { mode: 'new' } | { mode: 'edit'; repo: ProjectRepo } | null;

/**
 * PLQ-451 (D36): Ustawienia → Projekty → projekt → „Repozytoria”. A project has 0..N repositories;
 * one is the primary repository (agents work in it until per-task repository choice arrives).
 * Changes are saved right away, apart from the dialog's „Zapisz”.
 */
export function ProjectReposSection({ project }: { project: Project }) {
  const { org } = useSession();
  const qc = useQueryClient();
  const key = projectRepoKeys.project(org.id, project.id);
  const repos = useQuery({ queryKey: key, queryFn: () => api.get<ProjectReposResponse>(`/api/projects/${project.id}/repos`) });
  useWsEvent('project.repos.updated', ({ projectId, repos: list }) => {
    if (projectId === project.id) qc.setQueryData<ProjectReposResponse>(key, { repos: list });
  });
  const [editing, setEditing] = useState<Editing>(null);
  const [removing, setRemoving] = useState<ProjectRepo | null>(null);

  const done = (list: ProjectRepo[]) => {
    qc.setQueryData<ProjectReposResponse>(key, { repos: list });
    void qc.invalidateQueries({ queryKey: projectRepoKeys.org(org.id) });
  };
  const makePrimary = useMutation({
    mutationFn: (repo: ProjectRepo) => api.patch<ProjectReposResponse>(`/api/projects/${project.id}/repos/${repo.id}`, { primary: true }),
    onSuccess: ({ repos: list }, repo) => {
      done(list);
      toast.success(`Główne repozytorium: ${repo.name}`);
    },
    onError: (err) => toast.error('Nie udało się zmienić głównego repozytorium', { description: (err as Error).message }),
  });
  const remove = useMutation({
    mutationFn: (repo: ProjectRepo) => api.delete<ProjectReposResponse>(`/api/projects/${project.id}/repos/${repo.id}`),
    onSuccess: ({ repos: list }, repo) => {
      done(list);
      setRemoving(null);
      toast.success(`Usunięto repozytorium ${repo.name}`);
    },
    onError: (err) => toast.error('Nie udało się usunąć repozytorium', { description: (err as Error).message }),
  });

  const list = repos.data?.repos ?? [];
  return (
    <section className="space-y-2 rounded-lg border border-border p-3" aria-labelledby={`repos-${project.id}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p id={`repos-${project.id}`} className="text-sm font-medium">
            Repozytoria
          </p>
          <p className="text-xs text-muted">Gdzie pracują agenci. Projekt może mieć kilka repozytoriów; w głównym agenci tworzą worktree zadań.</p>
        </div>
        {editing === null && (
          <Button size="sm" variant="outline" icon={<Plus className="size-4" />} onClick={() => setEditing({ mode: 'new' })}>
            Dodaj
          </Button>
        )}
      </div>

      {repos.isLoading ? (
        <Spinner className="size-4" />
      ) : repos.isError ? (
        <p className="text-sm text-danger">Nie udało się wczytać repozytoriów.</p>
      ) : list.length === 0 && editing === null ? (
        <p className="text-sm text-muted">Brak repozytoriów. Agenci pracują wtedy w katalogu roboczym bez gita.</p>
      ) : (
        <ul className="divide-y divide-border">
          {list.map((repo) =>
            editing?.mode === 'edit' && editing.repo.id === repo.id ? (
              <li key={repo.id} className="py-2">
                <RepoForm project={project} repo={repo} onDone={(l) => (done(l), setEditing(null))} onCancel={() => setEditing(null)} />
              </li>
            ) : (
              <li key={repo.id} className="flex flex-wrap items-start gap-2 py-2">
                <GitBranch className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                    {repo.name}
                    <code className="text-xs font-normal text-subtle">{repo.slug}</code>
                    <Badge>{REPO_ROLE_LABEL[repo.role]}</Badge>
                    {repo.primary && (
                      <Badge tone="accent">
                        <Star className="size-3" aria-hidden />
                        Główne
                      </Badge>
                    )}
                  </p>
                  <p className="truncate font-mono text-xs text-muted">{repoSummary(repo)}</p>
                  {repo.description && <p className="text-xs text-muted">{repo.description}</p>}
                </div>
                <div className="flex w-full items-center justify-end gap-1 sm:w-auto">
                  {!repo.primary && (
                    <Button size="sm" variant="ghost" loading={makePrimary.isPending && makePrimary.variables?.id === repo.id} onClick={() => makePrimary.mutate(repo)}>
                      Ustaw jako główne
                    </Button>
                  )}
                  <Button size="icon-sm" variant="ghost" aria-label={`Edytuj ${repo.name}`} onClick={() => setEditing({ mode: 'edit', repo })}>
                    <Pencil className="size-4" />
                  </Button>
                  <Button size="icon-sm" variant="ghost" aria-label={`Usuń ${repo.name}`} onClick={() => setRemoving(repo)}>
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </li>
            ),
          )}
        </ul>
      )}

      {editing?.mode === 'new' && <RepoForm project={project} onDone={(l) => (done(l), setEditing(null))} onCancel={() => setEditing(null)} />}

      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => removing && remove.mutate(removing)}
        loading={remove.isPending}
        danger
        title={`Usunąć repozytorium „${removing?.name ?? ''}”?`}
        description={
          removing?.primary && list.length > 1
            ? 'To główne repozytorium. Główne stanie się następne na liście. Pliki w repozytorium i na GitHubie zostają.'
            : 'Repozytorium zniknie z projektu. Pliki w repozytorium i na GitHubie zostają.'
        }
        confirmLabel="Usuń"
      />
    </section>
  );
}

function RepoForm({ project, repo, onDone, onCancel }: { project: Project; repo?: ProjectRepo; onDone: (repos: ProjectRepo[]) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState<RepoDraft>(() => (repo ? repoDraftOf(repo) : EMPTY_REPO_DRAFT));
  const [touched, setTouched] = useState(false);
  // PLQ-457: the Sentry project per repository needs a server that stores it
  const sentry = useServerCapability('repo-webhooks') === true;
  const errors = repoDraftErrors(draft);
  const valid = Object.keys(errors).length === 0;
  const patch = repo ? updateRepoBody(repo, draft) : null;
  const save = useMutation({
    mutationFn: () =>
      repo ? api.patch<ProjectReposResponse>(`/api/projects/${project.id}/repos/${repo.id}`, patch) : api.post<ProjectReposResponse>(`/api/projects/${project.id}/repos`, createRepoBody(draft)),
    onSuccess: ({ repos }) => {
      toast.success(repo ? 'Zapisano repozytorium' : 'Dodano repozytorium');
      onDone(repos);
    },
    onError: (err) => toast.error('Nie udało się zapisać repozytorium', { description: (err as Error).message }),
  });
  const set = (k: keyof RepoDraft) => (e: { target: { value: string } }) => setDraft((d) => ({ ...d, [k]: e.target.value }));
  const show = (k: keyof RepoDraft) => (touched ? errors[k] : undefined);
  // a local server path is kept for repositories that already use one, never offered for new ones
  const kinds: ProjectRepoSourceKind[] = repo?.sourceKind === 'path' ? ['github', 'url', 'path'] : ['github', 'url'];
  const sourceHelp = draft.sourceKind === 'github' ? 'owner/nazwa' : draft.sourceKind === 'url' ? 'https://…, git@… albo ssh://…' : 'Bezwzględna ścieżka do klonu na serwerze';

  return (
    <form
      className="space-y-3 rounded-lg bg-surface-2/60 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        setTouched(true);
        if (valid && (!patch || Object.keys(patch).length > 0)) save.mutate();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Źródło">
          {(p) => (
            <Select {...p} value={draft.sourceKind} onChange={(e) => setDraft((d) => ({ ...d, sourceKind: e.target.value as ProjectRepoSourceKind }))}>
              {kinds.map((k) => (
                <option key={k} value={k}>
                  {REPO_SOURCE_LABEL[k]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={draft.sourceKind === 'github' ? 'Repozytorium GitHub' : draft.sourceKind === 'url' ? 'Adres repozytorium' : 'Ścieżka'} help={sourceHelp} error={show('source')}>
          {(p) => (
            <Input
              {...p}
              value={draft.source}
              onChange={set('source')}
              onBlur={() => !draft.name.trim() && nameFromSource(draft.source) && setDraft((d) => ({ ...d, name: nameFromSource(d.source) }))}
              placeholder={draft.sourceKind === 'github' ? 'acme/payments' : draft.sourceKind === 'url' ? 'https://git.example.com/acme/payments.git' : '/srv/repos/payments'}
              autoComplete="off"
              className="font-mono text-sm"
            />
          )}
        </Field>
        <Field label="Nazwa" error={show('name')}>
          {(p) => <Input {...p} value={draft.name} onChange={set('name')} placeholder="payments" autoComplete="off" />}
        </Field>
        <Field label="Identyfikator" help="Krótka nazwa w projekcie; puste = z nazwy" error={show('slug')}>
          {(p) => <Input {...p} value={draft.slug} onChange={set('slug')} placeholder="payments" autoComplete="off" className="font-mono text-sm" />}
        </Field>
        <Field label="Rola">
          {(p) => (
            <Select {...p} value={draft.role} onChange={(e) => setDraft((d) => ({ ...d, role: e.target.value as RepoDraft['role'] }))}>
              {PROJECT_REPO_ROLES.map((r) => (
                <option key={r} value={r}>
                  {REPO_ROLE_LABEL[r]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Gałąź domyślna" help="Puste = gałąź domyślna repozytorium">
          {(p) => <Input {...p} value={draft.defaultBranch} onChange={set('defaultBranch')} placeholder="main" autoComplete="off" />}
        </Field>
        {draft.sourceKind !== 'github' && (
          <Field label="Nazwa na GitHubie" help="owner/nazwa, dla webhooków i pull requestów (opcjonalnie)" error={show('githubRepo')}>
            {(p) => <Input {...p} value={draft.githubRepo} onChange={set('githubRepo')} placeholder="acme/payments" autoComplete="off" className="font-mono text-sm" />}
          </Field>
        )}
        {sentry && (
          <Field label="Projekt Sentry" help="Slug projektu w Sentry; zgłoszenia z niego trafią do tego repozytorium (opcjonalnie)" error={show('sentryProject')}>
            {(p) => <Input {...p} value={draft.sentryProject} onChange={set('sentryProject')} placeholder="payments-api" autoComplete="off" className="font-mono text-sm" />}
          </Field>
        )}
      </div>
      <Field label="Za co odpowiada" help="Krótki opis, np. „płatności i rozliczenia”. Pomoże wybrać właściwe repozytorium.">
        {(p) => <Textarea {...p} value={draft.description} onChange={set('description')} rows={2} />}
      </Field>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          Anuluj
        </Button>
        <Button type="submit" variant="primary" loading={save.isPending} disabled={(touched && !valid) || (patch !== null && Object.keys(patch).length === 0)}>
          {repo ? 'Zapisz repozytorium' : 'Dodaj repozytorium'}
        </Button>
      </div>
    </form>
  );
}
