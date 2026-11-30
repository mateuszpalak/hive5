import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore } from 'lucide-react';
import type { Project, UpdateProjectBody } from '@hive/contracts';
import { api } from '@/lib/api';
import { coreKeys } from '@/lib/query';
import { Button, ConfirmDialog, Dialog, Field, Input, Textarea, toast } from '@/ui';
import { ModuleSlot } from '@/lib/slots';
import { useServerCapability } from '@/lib/server-contract';
import { ProjectReposSection } from './ProjectRepos';
import { useSession } from './session';

const GITHUB_REPO_RE = /^[\w.-]+\/[\w.-]+$/;

interface Draft {
  name: string;
  description: string;
  githubRepo: string;
  defaultBranch: string;
  linearTeamId: string;
  linearProjectId: string;
  sentryProject: string;
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');

export function draftOf(project: Project): Draft {
  const s = project.settings ?? {};
  return {
    name: project.name,
    description: project.description,
    githubRepo: text(s.githubRepo),
    defaultBranch: text(s.defaultBranch),
    linearTeamId: text(s.linearTeamId),
    linearProjectId: text(s.linearProjectId),
    sentryProject: text(s.sentryProject),
  };
}

/**
 * PATCH body with only the changed fields ("" clears a setting). With project repositories
 * (PLQ-451) the repository and its branch are edited in „Repozytoria”, so `legacyRepo` is false and
 * those keys are never sent.
 */
export function projectPatch(project: Project, d: Draft, legacyRepo = true): UpdateProjectBody {
  const before = draftOf(project);
  const body: UpdateProjectBody = {};
  if (d.name.trim() !== before.name) body.name = d.name.trim();
  if (d.description !== before.description) body.description = d.description;
  const settings: Record<string, string> = {};
  const keys = legacyRepo ? (['githubRepo', 'defaultBranch', 'linearTeamId', 'linearProjectId', 'sentryProject'] as const) : (['linearTeamId', 'linearProjectId', 'sentryProject'] as const);
  for (const key of keys) {
    if (d[key].trim() !== before[key]) settings[key] = d[key].trim();
  }
  if (Object.keys(settings).length) body.settings = settings;
  return body;
}

/** Settings → Projekty: name, description, repository and integration mapping, archive (admins). */
export function EditProjectDialog({ project, onClose }: { project: Project | null; onClose: () => void }) {
  const { org } = useSession();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  // a server from before PLQ-451 (or still unknown) keeps the single „Repozytorium GitHub” field
  const reposSupported = useServerCapability('project-repos') === true;
  const repoWebhooks = useServerCapability('repo-webhooks') === true;
  // PLQ-456 (D36): the Linear team is set per board (Zadania → Tablice); the project field stays
  // only while it still holds a value from before, so it can be cleared
  const linearBoards = useServerCapability('linear-boards') === true;
  useEffect(() => setDraft(project ? draftOf(project) : null), [project]);

  const save = useMutation({
    mutationFn: (body: UpdateProjectBody) => api.patch<{ project: Project }>(`/api/projects/${project!.id}`, body),
    onSuccess: ({ project: p }, body) => {
      void qc.invalidateQueries({ queryKey: coreKeys.projects(org.id) });
      toast.success(body.archived === true ? `Zarchiwizowano projekt ${p.name}` : body.archived === false ? `Przywrócono projekt ${p.name}` : 'Zapisano projekt');
      setConfirmArchive(false);
      onClose();
    },
    onError: (err) => toast.error('Nie udało się zapisać projektu', { description: (err as Error).message }),
  });

  if (!project || !draft) return null;
  const set = (key: keyof Draft) => (e: { target: { value: string } }) => setDraft({ ...draft, [key]: e.target.value });
  const patch = projectPatch(project, draft, !reposSupported);
  const repoInvalid = !reposSupported && draft.githubRepo.trim() !== '' && !GITHUB_REPO_RE.test(draft.githubRepo.trim());
  const archived = project.archivedAt !== null;

  return (
    <>
      <Dialog
        open
        onClose={onClose}
        title={`Projekt ${project.name}`}
        description={
          reposSupported
            ? 'Repozytoria i mapowania integracji używane przez agentów (git worktree zadań), automatyzacje i synchronizację zadań.'
            : 'Repozytorium i mapowania integracji używane przez agentów (git worktree zadań), automatyzacje i synchronizację zadań.'
        }
        footer={
          <>
            <Button
              variant="ghost"
              className="mr-auto"
              icon={archived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
              onClick={() => (archived ? save.mutate({ archived: false }) : setConfirmArchive(true))}
            >
              {archived ? 'Przywróć' : 'Archiwizuj'}
            </Button>
            <Button variant="ghost" onClick={onClose}>
              Anuluj
            </Button>
            <Button variant="primary" loading={save.isPending} disabled={!draft.name.trim() || repoInvalid || Object.keys(patch).length === 0} onClick={() => save.mutate(patch)}>
              Zapisz
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Nazwa">{(p) => <Input {...p} value={draft.name} onChange={set('name')} />}</Field>
          <Field label="Opis">{(p) => <Textarea {...p} value={draft.description} onChange={set('description')} rows={3} />}</Field>
          {reposSupported && <ProjectReposSection project={project} />}
          <div className="grid gap-4 sm:grid-cols-2">
            {!reposSupported && (
              <>
                <Field label="Repozytorium GitHub" help="owner/nazwa — agenci pracują w git worktree tego repozytorium" error={repoInvalid ? 'Format: owner/nazwa' : undefined}>
                  {(p) => <Input {...p} value={draft.githubRepo} onChange={set('githubRepo')} placeholder="acme/sklep" autoComplete="off" />}
                </Field>
                <Field label="Domyślna gałąź" help="Puste = gałąź domyślna repozytorium">
                  {(p) => <Input {...p} value={draft.defaultBranch} onChange={set('defaultBranch')} placeholder="main" autoComplete="off" />}
                </Field>
              </>
            )}
            {(!linearBoards || text(project.settings?.linearTeamId) !== '') && (
              <Field
                label="Linear — zespół (ID)"
                help={linearBoards ? 'Dawne ustawienie. Zespół Linear przypisujesz teraz do tablicy (Zadania → Tablice); to pole działa tylko, gdy żadna tablica nie ma tego zespołu.' : undefined}
              >
                {(p) => <Input {...p} value={draft.linearTeamId} onChange={set('linearTeamId')} autoComplete="off" />}
              </Field>
            )}
            <Field label="Linear — projekt (ID)">{(p) => <Input {...p} value={draft.linearProjectId} onChange={set('linearProjectId')} autoComplete="off" />}</Field>
            <Field
              label="Sentry — projekt (slug)"
              help={
                repoWebhooks
                  ? 'Dla całego projektu. Projekt Sentry jednego repozytorium ustawisz w sekcji Repozytoria; ma on pierwszeństwo.'
                  : 'Błędy z tego projektu Sentry trafiają do tego projektu Hive5'
              }
            >
              {(p) => <Input {...p} value={draft.sentryProject} onChange={set('sentryProject')} placeholder="backend" autoComplete="off" />}
            </Field>
          </div>
          {linearBoards && <p className="text-xs text-muted">Zespół Linear przypisujesz do tablicy w Zadania → Tablice: zgłoszenia tego zespołu trafiają na tę tablicę.</p>}
          <p className="text-xs text-muted">Token GitHub (dla prywatnych repozytoriów i wypychania gałęzi) ustawisz w Integracje → GitHub.</p>
          {/* module sections (agents: the project's autonomy level, PLQ-430) — saved on their own, not with „Zapisz” */}
          <ModuleSlot name="project.settings" props={{ projectId: project.id, projectName: project.name }} />
        </div>
      </Dialog>
      <ConfirmDialog
        open={confirmArchive}
        onClose={() => setConfirmArchive(false)}
        onConfirm={() => save.mutate({ archived: true })}
        loading={save.isPending}
        danger
        title={`Zarchiwizować projekt „${project.name}”?`}
        description="Projekt zniknie z list i wyboru projektów. Zadania, workflow i wiedza zostają — projekt możesz przywrócić."
        confirmLabel="Archiwizuj"
      />
    </>
  );
}
