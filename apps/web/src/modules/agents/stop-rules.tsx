import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, OctagonPause, Plus, Trash2 } from 'lucide-react';
import { parseStopPattern, type AgentStopRule, type Id, type StopRuleInfo, type StopRulesListing } from '@hive/contracts';
import { api, useServerCapability, useSession } from '@/shell';
import { Badge, Button, Card, CardHeader, Field, Input, Select, Spinner, toast } from '@/ui';
import { relativeTime } from './format';

/**
 * PLQ-434 Settings › Reguły zatrzymania: the built-in stop rules (always on, can't be switched
 * off) and the organisation's own patterns (admins add and remove them). A matching tool call
 * always waits for a person, also for agents with „pełny dostęp” and despite „Zawsze pozwalaj”.
 */

export const stopRuleKeys = {
  list: (orgId: Id) => ['agents', 'stop-rules', orgId] as const,
  all: ['agents', 'stop-rules'] as const,
};

export function useStopRules() {
  const { org } = useSession();
  const supported = useServerCapability('stop-rules') !== false;
  return useQuery({
    queryKey: stopRuleKeys.list(org.id),
    enabled: supported,
    queryFn: () => api.get<StopRulesListing>('/api/agents/stop-rules'),
  });
}

function useAddStopRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { label: string; pattern: string; description?: string; projectId?: Id | null }) => api.post<{ rule: AgentStopRule }>('/api/agents/stop-rules', body),
    onSuccess: ({ rule }) => {
      toast.success('Dodano regułę zatrzymania', { description: `Agenci zawsze zapytają przed: ${rule.pattern}` });
      void qc.invalidateQueries({ queryKey: stopRuleKeys.all });
    },
  });
}

function useRemoveStopRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: Id) => api.delete<{ rule: AgentStopRule }>(`/api/agents/stop-rules/${id}`),
    onSuccess: () => {
      toast.success('Usunięto regułę zatrzymania');
      void qc.invalidateQueries({ queryKey: stopRuleKeys.all });
    },
    onError: (err) => toast.error('Nie udało się usunąć reguły', { description: (err as Error).message }),
  });
}

function BuiltinRow({ rule }: { rule: StopRuleInfo }) {
  return (
    <li className="flex min-w-0 items-start gap-3 py-2.5">
      <OctagonPause className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm font-medium text-fg">{rule.label}</p>
        <p className="text-xs text-muted">{rule.description}</p>
        {rule.examples && rule.examples.length > 0 && (
          <p className="text-xs text-subtle">
            Np.{' '}
            {rule.examples.slice(0, 3).map((ex, i) => (
              <span key={ex}>
                {i > 0 ? ', ' : ''}
                <code className="font-mono text-[12px] [overflow-wrap:anywhere] text-muted">{ex}</code>
              </span>
            ))}
          </p>
        )}
      </div>
      <Badge tone="neutral" className="shrink-0">
        <Lock aria-hidden /> Wbudowana
      </Badge>
    </li>
  );
}

function CustomRow({ rule, canManage }: { rule: AgentStopRule; canManage: boolean }) {
  const remove = useRemoveStopRule();
  return (
    <li className="flex min-w-0 items-start gap-3 py-2.5">
      <OctagonPause className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm font-medium text-fg">{rule.label}</p>
        <p className="font-mono text-[13px] [overflow-wrap:anywhere] text-fg">{rule.pattern}</p>
        {rule.description && <p className="text-xs text-muted">{rule.description}</p>}
        <div className="flex flex-wrap items-center gap-1">
          <Badge tone="neutral">{rule.projectId ? `projekt: ${rule.projectName ?? '—'}` : 'cała organizacja'}</Badge>
          <span className="text-xs text-muted">
            {rule.createdByName ? `${rule.createdByName}, ` : ''}
            {relativeTime(rule.createdAt)}
          </span>
        </div>
      </div>
      {canManage && (
        <Button
          size="sm"
          variant="ghost"
          icon={<Trash2 className="size-4" />}
          loading={remove.isPending}
          aria-label={`Usuń regułę ${rule.label}`}
          onClick={() => remove.mutate(rule.id)}
          className="shrink-0"
        >
          Usuń
        </Button>
      )}
    </li>
  );
}

function AddStopRuleForm({ onDone }: { onDone: () => void }) {
  const { projects } = useSession();
  const add = useAddStopRule();
  const [label, setLabel] = useState('');
  const [pattern, setPattern] = useState('');
  const [description, setDescription] = useState('');
  const [projectId, setProjectId] = useState('');
  const [touched, setTouched] = useState(false);
  const parsed = pattern.trim() ? parseStopPattern(pattern) : null;
  const patternError = touched && parsed && !parsed.ok ? parsed.reason : add.error ? (add.error as Error).message : undefined;

  const submit = () => {
    setTouched(true);
    if (!label.trim() || !parsed?.ok) return;
    add.mutate({ label: label.trim(), pattern: pattern.trim(), ...(description.trim() ? { description: description.trim() } : {}), projectId: projectId || null }, { onSuccess: onDone });
  };

  return (
    <form
      className="space-y-3 rounded-lg border border-border bg-surface-2/50 p-3"
      aria-label="Nowa reguła zatrzymania"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onDone();
      }}
    >
      <Field
        label="Polecenie"
        help="Nazwa programu i słowa, które muszą wystąpić w tej kolejności. * zastępuje dowolny tekst, np. docker system prune, gh repo delete, npm run deploy:*"
        error={patternError}
      >
        {(p) => (
          <Input
            {...p}
            autoFocus
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            onBlur={() => setTouched(true)}
            placeholder="docker system prune"
            className="font-mono"
            maxLength={300}
          />
        )}
      </Field>
      <Field label="Nazwa" help="Widoczna na karcie zgody: „Reguła zatrzymania: …”" error={touched && !label.trim() ? 'Podaj nazwę reguły' : undefined}>
        {(p) => <Input {...p} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Czyszczenie Dockera" maxLength={120} />}
      </Field>
      <Field label="Dlaczego (opcjonalnie)">
        {(p) => <Input {...p} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Usuwa obrazy i wolumeny z danymi" maxLength={500} />}
      </Field>
      <Field label="Gdzie">
        {(p) => (
          <Select {...p} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">Cała organizacja</option>
            {projects.map((pr) => (
              <option key={pr.id} value={pr.id}>
                Projekt: {pr.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" variant="primary" icon={<Plus className="size-4" />} loading={add.isPending}>
          Dodaj regułę
        </Button>
        <Button size="sm" variant="ghost" disabled={add.isPending} onClick={onDone}>
          Anuluj
        </Button>
      </div>
    </form>
  );
}

/** Settings › Reguły zatrzymania */
export function StopRulesPanel() {
  const supported = useServerCapability('stop-rules') !== false;
  const query = useStopRules();
  const [adding, setAdding] = useState(false);
  if (!supported)
    return (
      <Card>
        <CardHeader title="Reguły zatrzymania" description="Ten serwer Hive5 nie obsługuje jeszcze reguł zatrzymania. Poproś administratora o aktualizację serwera." />
      </Card>
    );
  const data = query.data;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title="Reguły zatrzymania"
          description="Przed tymi poleceniami agent zawsze zatrzymuje się i czeka na człowieka — także w trybie „pełny dostęp” i mimo reguł „Zawsze pozwalaj na…”. Wystarczy, że pasuje jedno polecenie z łańcucha (&&, ;, |, bash -c, sudo)."
        />
        <div className="px-4 pb-2">
          {query.isLoading ? (
            <Spinner />
          ) : query.error || !data ? (
            <p className="pb-2 text-sm text-muted">Nie udało się wczytać reguł zatrzymania.</p>
          ) : (
            <ul className="divide-y divide-border" aria-label="Wbudowane reguły zatrzymania">
              {data.builtin.map((r) => (
                <BuiltinRow key={r.id} rule={r} />
              ))}
            </ul>
          )}
        </div>
      </Card>
      {data && (
        <Card>
          <CardHeader
            title="Reguły organizacji"
            description={data.canManage ? 'Własne polecenia, przed którymi agenci zawsze pytają. Wbudowanych reguł nie da się wyłączyć.' : 'Dodaje je i usuwa administrator organizacji.'}
            actions={
              data.canManage && !adding ? (
                <Button size="sm" variant="outline" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
                  Dodaj regułę
                </Button>
              ) : undefined
            }
          />
          <div className="space-y-3 px-4 pb-3">
            {adding && <AddStopRuleForm onDone={() => setAdding(false)} />}
            {data.custom.length ? (
              <ul className="divide-y divide-border" aria-label="Reguły zatrzymania organizacji">
                {data.custom.map((r) => (
                  <CustomRow key={r.id} rule={r} canManage={data.canManage} />
                ))}
              </ul>
            ) : (
              !adding && <p className="text-sm text-muted">Brak własnych reguł — działają tylko wbudowane.</p>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
