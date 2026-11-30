import { useEffect, useMemo, useState } from 'react';
import { ShieldCheck, Trash2 } from 'lucide-react';
import type { Id, OrgRole } from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, Button, Card, Field, Input, Select, Spinner, Switch, toast } from '@/ui';
import { useCatalog, useDeleteProjectGateRules, useGateRules, useSaveGateRules } from './api';
import { formFromRules, ROLE_OPTIONS, rulesFromForm, rulesSummary, type RuleForm } from './gate-logic';
import type { GateRulesRow } from './types';

/**
 * Ustawienia → Reguły bramek (PLAN §15.1 p.12): organization and project defaults of the gate
 * rules card. Admins edit them; they apply to gates opened from now on (a running gate keeps the
 * rules it opened with). Levels only add requirements — a project or workflow cannot weaken the
 * organization's rules.
 */
export function GateRulesSettings() {
  const { projects } = useSession();
  const q = useGateRules();
  const [projectId, setProjectId] = useState<Id | ''>('');
  if (q.isLoading) {
    return (
      <div className="grid place-items-center py-12">
        <Spinner />
      </div>
    );
  }
  if (!q.data) return <p className="text-sm text-danger">Nie udało się wczytać reguł bramek.</p>;
  const { org, projects: projectRules, canEdit } = q.data;
  const selected = projectRules.find((r) => r.projectId === projectId) ?? null;
  return (
    <div className="space-y-6">
      <div>
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <ShieldCheck className="size-4 text-accent" />
          Reguły bramek akceptacji
        </h2>
        <p className="mt-1 text-sm text-muted">
          Domyślne wymagania każdej bramki w workflow. Reguły organizacji, projektu i samej bramki się sumują: obowiązuje najwyższa minimalna liczba akceptacji, a role, osoby i checki CI dochodzą do
          siebie. Agent nigdy nie zastępuje akceptacji człowieka — tej reguły nie da się wyłączyć.
        </p>
        {!canEdit && <p className="mt-2 text-sm text-muted">Reguły może zmieniać administrator organizacji.</p>}
      </div>

      <RuleSetEditor key={`org:${org?.updatedAt ?? ''}`} title="Organizacja" description="Obowiązują we wszystkich projektach." row={org} projectId={null} canEdit={canEdit} />

      <Card className="space-y-4 p-4">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold">Projekt</h3>
          <p className="text-xs text-muted">Dodatkowe wymagania dla bramek w workflow wybranego projektu.</p>
        </div>
        {projectRules.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label="Projekty z własnymi regułami">
            {projectRules.map((r) => (
              <li key={r.projectId}>
                <button type="button" onClick={() => setProjectId(r.projectId!)} className="rounded-md bg-surface-2 px-2 py-0.5 text-xs font-medium ring-1 ring-border hover:ring-accent">
                  {projects.find((p) => p.id === r.projectId)?.name ?? 'Projekt'}
                </button>
              </li>
            ))}
          </ul>
        )}
        <Field label="Wybierz projekt">
          {(p) => (
            <Select {...p} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">—</option>
              {projects.map((pr) => (
                <option key={pr.id} value={pr.id}>
                  {pr.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {projectId && (
          <RuleSetEditor
            key={`${projectId}:${selected?.updatedAt ?? ''}`}
            title={projects.find((p) => p.id === projectId)?.name ?? 'Projekt'}
            row={selected}
            projectId={projectId}
            canEdit={canEdit}
            embedded
          />
        )}
      </Card>
    </div>
  );
}

function RuleSetEditor({
  title,
  description,
  row,
  projectId,
  canEdit,
  embedded = false,
}: {
  title: string;
  description?: string;
  row: GateRulesRow | null;
  projectId: Id | null;
  canEdit: boolean;
  embedded?: boolean;
}) {
  const catalog = useCatalog();
  const save = useSaveGateRules();
  const remove = useDeleteProjectGateRules();
  const [form, setForm] = useState<RuleForm>(() => formFromRules(row?.rules));
  useEffect(() => setForm(formFromRules(row?.rules)), [row?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const members = catalog.data?.members ?? [];
  const memberName = (id: string) => members.find((m) => m.id === id)?.name ?? 'Użytkownik';
  const { rules, error } = useMemo(() => rulesFromForm(form), [form]);
  const summary = rulesSummary(row?.rules, memberName);
  const patch = (p: Partial<RuleForm>) => setForm((f) => ({ ...f, ...p }));
  const toggleRole = (role: OrgRole, on: boolean) => patch({ requiredRoles: on ? [...new Set([...form.requiredRoles, role])] : form.requiredRoles.filter((r) => r !== role) });
  const toggleUser = (id: Id, on: boolean) => patch({ requiredUserIds: on ? [...new Set([...form.requiredUserIds, id])] : form.requiredUserIds.filter((u) => u !== id) });
  const onSave = async () => {
    if (error) return;
    try {
      await save.mutateAsync({ projectId, rules });
      toast.success('Zapisano reguły bramek', { description: title });
    } catch (err) {
      toast.error('Nie udało się zapisać reguł', { description: (err as Error).message });
    }
  };
  const body = (
    <div className="space-y-4">
      {!embedded && (
        <div className="space-y-1">
          <h3 className="text-sm font-semibold">{title}</h3>
          {description && <p className="text-xs text-muted">{description}</p>}
        </div>
      )}
      <div className="flex flex-wrap gap-1.5" aria-label="Obecne reguły">
        {summary.length ? summary.map((line) => <Badge key={line}>{line}</Badge>) : <span className="text-xs text-muted">Brak dodatkowych reguł.</span>}
      </div>
      <fieldset disabled={!canEdit} className="space-y-4">
        <Field label="Minimalna liczba akceptacji ludzi" help="Pusta wartość — decydują ustawienia bramki." error={error ?? undefined}>
          {(p) => (
            <Input {...p} inputMode="numeric" className="max-w-32" value={form.minApprovals} placeholder="np. 2" onChange={(e) => patch({ minApprovals: e.target.value.replace(/[^\d]/g, '') })} />
          )}
        </Field>
        <div className="space-y-1">
          <div className="text-sm font-medium">Wymagana akceptacja osoby z rolą</div>
          {ROLE_OPTIONS.filter((r) => r.value !== 'member').map((r) => (
            <label key={r.value} className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-accent" checked={form.requiredRoles.includes(r.value)} onChange={(e) => toggleRole(r.value, e.target.checked)} />
              {r.label}
            </label>
          ))}
        </div>
        <details className="rounded-lg border border-border p-2" open={form.requiredUserIds.length > 0}>
          <summary className="cursor-pointer text-sm font-medium">Wymagane osoby{form.requiredUserIds.length ? ` (${form.requiredUserIds.length})` : ''}</summary>
          <div className="mt-1.5 max-h-48 space-y-1 overflow-y-auto">
            {members.map((m) => (
              <label key={m.id} className="flex items-center gap-2 rounded-md px-1 py-1 text-sm">
                <input type="checkbox" className="size-4 accent-accent" checked={form.requiredUserIds.includes(m.id)} onChange={(e) => toggleUser(m.id, e.target.checked)} />
                <span className="min-w-0 flex-1 truncate">{m.name}</span>
                <span className="hidden text-xs text-subtle sm:inline">{m.email}</span>
              </label>
            ))}
          </div>
        </details>
        <Field
          label="Wymagane checki CI"
          help="Nazwy checków GitHub (oddzielone przecinkami). Dotyczą przebiegów z commitem lub pull requestem, gdy integracja GitHub jest skonfigurowana. Check tylko dla jednego repozytorium: nazwa@repozytorium, np. test@payments (identyfikator repozytorium albo owner/nazwa)."
        >
          {(p) => <Input {...p} value={form.requiredChecks} placeholder="build, test@payments" onChange={(e) => patch({ requiredChecks: e.target.value })} />}
        </Field>
        <Field label="Wymagane artefakty" help="Nazwy artefaktów, które muszą powstać przed zatwierdzeniem.">
          {(p) => <Input {...p} value={form.requiredArtifacts} placeholder="plan, test-report" onChange={(e) => patch({ requiredArtifacts: e.target.value })} />}
        </Field>
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm">
            Niezależne review
            <span className="block text-xs text-muted">Autor pracy (osoba, która uruchomiła przebieg, albo przypisana do zadania) nie może jej zatwierdzić.</span>
          </span>
          <Switch checked={form.independentReview} label="Niezależne review" onChange={(v) => patch({ independentReview: v })} />
        </div>
      </fieldset>
      {canEdit && (
        <div className="flex flex-wrap justify-end gap-2">
          {projectId && row && (
            <Button
              size="sm"
              variant="ghost"
              icon={<Trash2 className="size-4" />}
              loading={remove.isPending}
              onClick={() =>
                void remove.mutateAsync(projectId).then(
                  () => toast.success('Usunięto reguły projektu'),
                  (err: Error) => toast.error('Nie udało się usunąć reguł', { description: err.message }),
                )
              }
            >
              Usuń reguły projektu
            </Button>
          )}
          <Button size="sm" variant="primary" disabled={!!error} loading={save.isPending} onClick={() => void onSave()}>
            Zapisz
          </Button>
        </div>
      )}
    </div>
  );
  return embedded ? body : <Card className="p-4">{body}</Card>;
}
