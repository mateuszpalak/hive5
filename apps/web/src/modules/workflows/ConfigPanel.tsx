import { RunnerSelect } from '@/shell';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Lock, Trash2, X } from 'lucide-react';
import type { Json, JsonObject, WorkflowNodeKind } from '@hive/contracts';
import { Badge, Button, cn, Field, Input, Select, Switch, Textarea } from '@/ui';
import { edgeKind, type HiveFlowEdge, type HiveFlowNode } from './graph-utils';
import { NODE_KIND_META } from './meta';
import type { Catalog, CatalogAction } from './types';
import { ROLE_OPTIONS } from './gate-logic';

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' ? String(v) : typeof v === 'string' ? v : '');

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3 border-t border-border pt-4 first:border-t-0 first:pt-0">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-subtle">{title}</h4>
      {children}
    </section>
  );
}

/** Clickable list of template variables (inserted at the end of the focused field by the caller). */
function VariablesHelp({ nodeIds, onInsert }: { nodeIds: string[]; onInsert?: (v: string) => void }) {
  const vars = ['task.title', 'task.description', 'context.<klucz>', 'prev.result', ...nodeIds.slice(0, 8).map((id) => `steps.${id}.result`), 'artifacts.<nazwa>.title', 'lastRejection.comment'];
  return (
    <div className="rounded-lg bg-surface-2 p-2.5 text-xs text-muted">
      <p className="mb-1.5">
        Zmienne w <code className="font-mono">{'{{…}}'}</code> — np. filtry <code className="font-mono">| default: "…"</code>, <code className="font-mono">| json</code>:
      </p>
      <div className="flex flex-wrap gap-1">
        {vars.map((v) => (
          <button key={v} type="button" onClick={() => onInsert?.(`{{${v}}}`)} className="rounded bg-surface px-1.5 py-0.5 font-mono text-[11px] text-fg ring-1 ring-border hover:ring-accent">
            {`{{${v}}}`}
          </button>
        ))}
      </div>
    </div>
  );
}

function TemplateArea({
  label,
  value,
  onChange,
  nodeIds,
  rows = 5,
  help,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  nodeIds: string[];
  rows?: number;
  help?: string;
  placeholder?: string;
}) {
  return (
    <div className="space-y-2">
      <Field label={label} {...(help ? { help } : {})}>
        {(p) => <Textarea {...p} rows={rows} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} className="font-mono text-[13px]" />}
      </Field>
      <VariablesHelp nodeIds={nodeIds} onInsert={(v) => onChange(value ? `${value}${value.endsWith(' ') || value.endsWith('\n') ? '' : ' '}${v}` : v)} />
    </div>
  );
}

function ArtifactFields({ config, set }: { config: JsonObject; set: (k: string, v: Json | undefined) => void }) {
  const a = config['artifact'];
  const obj = a && typeof a === 'object' && !Array.isArray(a) ? (a as JsonObject) : null;
  const enabled = !!obj || a === true || (typeof a === 'string' && a !== '');
  const name = obj ? str(obj['name']) : typeof a === 'string' ? a : '';
  const title = obj ? str(obj['title']) : '';
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm">Zapisz wynik jako artefakt (dokument w wiedzy)</span>
        <Switch checked={enabled} label="Zapisz artefakt" onChange={(v) => set('artifact', v ? { name: name || 'wynik', title } : undefined)} />
      </div>
      {enabled && (
        <div className="grid grid-cols-2 gap-2">
          <Field label="Nazwa" help="np. prd — do wymagań bramki">
            {(p) => <Input {...p} value={name} onChange={(e) => set('artifact', { name: e.target.value, title })} />}
          </Field>
          <Field label="Tytuł dokumentu">{(p) => <Input {...p} value={title} placeholder="{{task.title}}" onChange={(e) => set('artifact', { name, title: e.target.value })} />}</Field>
        </div>
      )}
    </div>
  );
}

/** value of the agent picker: `<slug>` for Hive5 agents, `a2a:<slug>` for remote A2A agents */
export function agentChoiceValue(config: Record<string, unknown>, catalog: Catalog | undefined): string {
  const remote = str(config['remoteAgent']) || str(config['remoteAgentId']);
  if (remote) {
    const r = (catalog?.remoteAgents ?? []).find((x) => x.slug === remote || x.id === remote);
    return `a2a:${r?.slug ?? remote}`;
  }
  const current = str(config['agentId']) || str(config['agentSlug']);
  return (catalog?.agents ?? []).find((a) => a.id === current || a.slug === current)?.slug ?? '';
}

function AgentForm({ config, set, catalog, nodeIds }: FormProps) {
  const agents = catalog?.agents ?? [];
  const remoteAgents = catalog?.remoteAgents ?? [];
  const remote = str(config['remoteAgent']) || str(config['remoteAgentId']);
  const current = remote || str(config['agentId']) || str(config['agentSlug']);
  const known = remote ? remoteAgents.some((r) => r.slug === remote || r.id === remote) : agents.some((a) => a.id === current || a.slug === current);
  const choose = (value: string) => {
    if (value.startsWith('a2a:')) {
      set('remoteAgent', value.slice(4));
      set('remoteAgentId', undefined);
      set('agentSlug', undefined);
      set('agentId', undefined);
    } else {
      set('agentSlug', value);
      set('agentId', undefined);
      set('remoteAgent', undefined);
      set('remoteAgentId', undefined);
    }
  };
  return (
    <>
      <Section title="Agent">
        <Field
          label="Agent"
          help={
            agents.length === 0 && remoteAgents.length === 0
              ? 'Brak agentów w organizacji — wpisz slug agenta (np. z marketplace).'
              : remote
                ? 'Zdalny agent A2A: dostaje instrukcję i zwraca wynik; gdy poprosi o więcej informacji, krok trafia do „Sprawdź ręcznie”.'
                : undefined
          }
        >
          {(p) =>
            agents.length || remoteAgents.length ? (
              <Select {...p} value={known ? agentChoiceValue(config, catalog) : ''} onChange={(e) => choose(e.target.value)}>
                <option value="">— wybierz agenta —</option>
                {agents.length > 0 && (
                  <optgroup label="Agenci Hive5">
                    {agents.map((a) => (
                      <option key={a.id} value={a.slug}>
                        {a.name}
                        {a.role ? ` · ${a.role}` : ''}
                      </option>
                    ))}
                  </optgroup>
                )}
                {remoteAgents.length > 0 && (
                  <optgroup label="Zdalni agenci (A2A)">
                    {remoteAgents.map((r) => (
                      <option key={r.id} value={`a2a:${r.slug}`}>
                        {r.name} · A2A
                      </option>
                    ))}
                  </optgroup>
                )}
              </Select>
            ) : (
              <Input {...p} value={str(config['agentSlug'])} placeholder="code-reviewer" onChange={(e) => set('agentSlug', e.target.value)} />
            )
          }
        </Field>
        {!known && current && (agents.length > 0 || remoteAgents.length > 0) && (
          <p className="text-xs text-warning">{remote ? `Zdalny agent „${current}” nie jest zarejestrowany w organizacji.` : `Agent „${current}” nie jest zainstalowany w organizacji.`}</p>
        )}
        <TemplateArea
          label="Instrukcja"
          value={str(config['instruction'])}
          onChange={(v) => set('instruction', v)}
          nodeIds={nodeIds}
          rows={7}
          placeholder="Przygotuj plan techniczny dla {{task.title}}…"
        />
      </Section>
      <Section title="Wynik">
        <ArtifactFields config={config} set={set} />
      </Section>
      <Section title="Zaawansowane">
        <div className="grid grid-cols-3 gap-2">
          <Field label="Model">{(p) => <Input {...p} value={str(config['model'])} placeholder="domyślny" onChange={(e) => set('model', e.target.value || undefined)} />}</Field>
          <Field label="Ponowienia">
            {(p) => <Input {...p} type="number" min={0} max={5} value={num(config['retries'])} onChange={(e) => set('retries', e.target.value === '' ? undefined : Number(e.target.value))} />}
          </Field>
          <Field label="Limit (min)">
            {(p) => <Input {...p} type="number" min={0} value={num(config['timeoutMinutes'])} onChange={(e) => set('timeoutMinutes', e.target.value === '' ? undefined : Number(e.target.value))} />}
          </Field>
        </div>
        {!remote && (
          <Field label="Gdzie działa agent" help="Nadpisuje domyślny runner agenta dla tego kroku. „Moje urządzenie” = urządzenie osoby uruchamiającej przebieg.">
            {(p) => <RunnerSelect {...p} value={str(config['runner']) || null} defaultLabel="Domyślnie (ustawienie agenta)" onChange={(v) => set('runner', v ?? undefined)} />}
          </Field>
        )}
      </Section>
    </>
  );
}

/** Shown on gates a member cannot change (server: PUT /api/workflows/:id → 403). */
export const APPROVAL_LOCK_MESSAGE = 'Zatwierdzających, kryteria i ścieżki decyzji tej bramki może zmienić tylko administrator.';

function LockNote({ children }: { children: ReactNode }) {
  return (
    <p role="note" className="flex items-start gap-2 rounded-lg bg-accent-soft px-3 py-2 text-xs text-warning">
      <Lock className="mt-0.5 size-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

function ApprovalForm({ config, set, catalog, nodeIds, locked }: FormProps) {
  const approvers = config['approvers'];
  const mode = Array.isArray(approvers) ? 'specific' : approvers === 'project_admins' || approvers === 'org_admins' ? 'admins' : 'starter';
  const selected = new Set(Array.isArray(approvers) ? approvers.map(String) : []);
  const required = Array.isArray(config['requiredArtifacts']) ? config['requiredArtifacts'].map(String) : [];
  const [requiredText, setRequiredText] = useState(required.join(', '));
  useEffect(() => setRequiredText(required.join(', ')), [required.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <fieldset disabled={locked} className="space-y-4">
      {locked && <LockNote>{APPROVAL_LOCK_MESSAGE}</LockNote>}
      <Section title="Kto zatwierdza">
        <Select aria-label="Zatwierdzający" value={mode} onChange={(e) => set('approvers', e.target.value === 'specific' ? [] : e.target.value === 'admins' ? 'project_admins' : 'starter')}>
          <option value="starter">Osoba uruchamiająca przebieg</option>
          <option value="admins">Administratorzy organizacji</option>
          <option value="specific">Wybrane osoby…</option>
        </Select>
        {mode === 'specific' && (
          <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-border p-1.5">
            {(catalog?.members ?? []).map((m) => (
              <label key={m.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-surface-2">
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--color-accent)]"
                  checked={selected.has(m.id)}
                  onChange={(e) => {
                    const next = new Set(selected);
                    if (e.target.checked) next.add(m.id);
                    else next.delete(m.id);
                    set('approvers', [...next]);
                  }}
                />
                <span className="min-w-0 flex-1 truncate">{m.name}</span>
                <span className="text-xs text-subtle">{m.email}</span>
              </label>
            ))}
          </div>
        )}
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm">Wymagana zgoda wszystkich</span>
          <Switch checked={config['mode'] === 'all'} label="Wszyscy muszą zatwierdzić" onChange={(v) => set('mode', v ? 'all' : undefined)} />
        </div>
      </Section>
      <Section title="Kryteria">
        <Field label="Tytuł prośby">{(p) => <Input {...p} value={str(config['title'])} placeholder="np. Akceptacja planu" onChange={(e) => set('title', e.target.value || undefined)} />}</Field>
        <TemplateArea label="Kryteria akceptacji" value={str(config['criteria'])} onChange={(v) => set('criteria', v)} nodeIds={nodeIds} rows={4} placeholder="Plan zawiera ryzyka i plan testów…" />
        <Field label="Wymagane artefakty" help="Nazwy artefaktów (oddzielone przecinkami), które muszą istnieć przed zatwierdzeniem.">
          {(p) => (
            <Input
              {...p}
              value={requiredText}
              placeholder="prd, plan"
              onChange={(e) => setRequiredText(e.target.value)}
              onBlur={() =>
                set(
                  'requiredArtifacts',
                  requiredText
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean),
                )
              }
            />
          )}
        </Field>
      </Section>
      <GateRulesSection config={config} set={set} catalog={catalog} />
      <Section title="Po odrzuceniu">
        <Select aria-label="Po odrzuceniu" value={config['onReject'] === 'fail' ? 'fail' : 'route'} onChange={(e) => set('onReject', e.target.value)}>
          <option value="route">Idź ścieżką „Odrzucono” (np. z powrotem do poprawki)</option>
          <option value="fail">Zakończ przebieg błędem</option>
        </Select>
        <p className="text-xs text-muted">Połącz bramkę z poprzednim krokiem i ustaw warunek krawędzi na „Odrzucono”, aby wrócić do poprawki. Komentarz trafi do agenta.</p>
      </Section>
    </fieldset>
  );
}

/**
 * v3 (PLAN §15.1 p.12): workflow-level rules of the gate. Org and project defaults (Ustawienia →
 * Reguły bramek) add to these; the gate passes only when the whole rules card is green.
 */
function GateRulesSection({ config, set, catalog }: Pick<FormProps, 'config' | 'set' | 'catalog'>) {
  const list = (key: string) =>
    Array.isArray(config[key])
      ? (config[key] as unknown[]).map(String)
      : typeof config[key] === 'string'
        ? String(config[key])
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean)
        : [];
  const roles = new Set(list('requiredRoles'));
  const users = new Set(list('requiredUsers'));
  const checks = list('requiredChecks');
  const [checksText, setChecksText] = useState(checks.join(', '));
  useEffect(() => setChecksText(checks.join(', ')), [checks.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (key: string, current: Set<string>, id: string, on: boolean) => {
    const next = new Set(current);
    if (on) next.add(id);
    else next.delete(id);
    set(key, next.size ? [...next] : undefined);
  };
  return (
    <Section title="Reguły bramki">
      <p className="text-xs text-muted">Agent nigdy nie zastępuje akceptacji człowieka. Reguły organizacji i projektu dochodzą do tych poniżej.</p>
      <div className="space-y-1">
        <div className="text-sm font-medium">Wymagana akceptacja osoby z rolą</div>
        {ROLE_OPTIONS.filter((r) => r.value !== 'member').map((r) => (
          <label key={r.value} className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-accent" checked={roles.has(r.value)} onChange={(e) => toggle('requiredRoles', roles, r.value, e.target.checked)} />
            {r.label}
          </label>
        ))}
      </div>
      <details className="rounded-lg border border-border p-2" open={users.size > 0}>
        <summary className="cursor-pointer text-sm font-medium">Wymagane osoby{users.size ? ` (${users.size})` : ''}</summary>
        <div className="mt-1.5 max-h-40 space-y-1 overflow-y-auto">
          {(catalog?.members ?? []).map((m) => (
            <label key={m.id} className="flex items-center gap-2 rounded-md px-1 py-1 text-sm">
              <input type="checkbox" className="size-4 accent-accent" checked={users.has(m.id)} onChange={(e) => toggle('requiredUsers', users, m.id, e.target.checked)} />
              <span className="min-w-0 flex-1 truncate">{m.name}</span>
            </label>
          ))}
        </div>
      </details>
      <Field
        label="Wymagane checki CI"
        help="Nazwy checków GitHub (np. build, test), które muszą przejść na commicie lub pull requeście przebiegu. Check tylko dla jednego repozytorium: nazwa@repozytorium, np. test@payments."
      >
        {(p) => (
          <Input
            {...p}
            value={checksText}
            placeholder="build, test"
            onChange={(e) => setChecksText(e.target.value)}
            onBlur={() => {
              const next = [
                ...new Set(
                  checksText
                    .split(',')
                    .map((x) => x.trim())
                    .filter(Boolean),
                ),
              ];
              set('requiredChecks', next.length ? next : undefined);
            }}
          />
        )}
      </Field>
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm">
          Niezależne review
          <span className="block text-xs text-muted">Osoba, która uruchomiła przebieg albo jest przypisana do zadania, nie może zatwierdzić własnej pracy.</span>
        </span>
        <Switch checked={config['independentReview'] === true} label="Niezależne review" onChange={(v) => set('independentReview', v ? true : undefined)} />
      </div>
    </Section>
  );
}

function ConditionForm({ config, set }: FormProps) {
  return (
    <Section title="Wyrażenie">
      <Field label="Warunek" help="Np. task.priority in ['high', 'urgent'] && len(steps.review.result) > 0">
        {(p) => <Textarea {...p} rows={3} className="font-mono text-[13px]" value={str(config['expression'])} onChange={(e) => set('expression', e.target.value)} />}
      </Field>
      <div className="rounded-lg bg-surface-2 p-2.5 text-xs leading-relaxed text-muted">
        Operatory: <code>== != &lt; &gt; &amp;&amp; || not in contains startsWith matches</code>. Funkcje: <code>len lower upper exists empty</code>. Krawędzie wychodzące oznacz warunkiem <b>Tak</b> /{' '}
        <b>Nie</b>.
      </div>
    </Section>
  );
}

function ParamsEditor({ action, value, onChange, nodeIds }: { action: CatalogAction | undefined; value: JsonObject; onChange: (v: JsonObject) => void; nodeIds: string[] }) {
  const props = action?.params?.properties ?? {};
  const keys = Object.keys(props);
  const [raw, setRaw] = useState(() => JSON.stringify(value, null, 2));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setRaw(JSON.stringify(value, null, 2)), [JSON.stringify(value)]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-3">
      {keys.map((k) => (
        <Field key={k} label={`${k}${action?.params?.required?.includes(k) ? ' *' : ''}`} {...(props[k]?.description ? { help: props[k]!.description } : {})}>
          {(p) =>
            k === 'body' || k === 'text' || k === 'description' ? (
              <Textarea
                {...p}
                rows={3}
                className="font-mono text-[13px]"
                value={typeof value[k] === 'string' ? (value[k] as string) : value[k] === undefined ? '' : JSON.stringify(value[k])}
                onChange={(e) => onChange({ ...value, [k]: e.target.value })}
              />
            ) : (
              <Input
                {...p}
                className="font-mono text-[13px]"
                value={typeof value[k] === 'string' ? (value[k] as string) : value[k] === undefined ? '' : JSON.stringify(value[k])}
                onChange={(e) => onChange({ ...value, [k]: e.target.value })}
              />
            )
          }
        </Field>
      ))}
      <Field label="Parametry (JSON)" error={error ?? undefined} help={keys.length ? 'Zaawansowane — wszystkie parametry naraz.' : 'Obiekt JSON; wartości mogą używać {{zmiennych}}.'}>
        {(p) => (
          <Textarea
            {...p}
            rows={5}
            className="font-mono text-[12px]"
            value={raw}
            onChange={(e) => {
              setRaw(e.target.value);
              try {
                const v = JSON.parse(e.target.value || '{}') as unknown;
                if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Oczekiwano obiektu');
                setError(null);
                onChange(v as JsonObject);
              } catch (err) {
                setError(`Niepoprawny JSON: ${(err as Error).message}`);
              }
            }}
          />
        )}
      </Field>
      <VariablesHelp nodeIds={nodeIds} />
    </div>
  );
}

function ActionForm({ config, set, catalog, nodeIds }: FormProps) {
  const actions = useMemo(() => catalog?.actions ?? [], [catalog]);
  const current = str(config['action']);
  const action = actions.find((a) => a.name === current);
  const byApp = useMemo(() => {
    const m = new Map<string, CatalogAction[]>();
    for (const a of actions) m.set(a.app, [...(m.get(a.app) ?? []), a]);
    return [...m.entries()];
  }, [actions]);
  return (
    <>
      <Section title="Akcja">
        <Field label="Akcja" {...(action ? { help: action.description } : {})}>
          {(p) => (
            <Select {...p} value={current} onChange={(e) => set('action', e.target.value)}>
              <option value="">— wybierz akcję —</option>
              {!action && current && <option value={current}>{current}</option>}
              {byApp.map(([app, list]) => (
                <optgroup key={app} label={app === 'hive' ? 'Hive5' : app}>
                  {list.map((a) => (
                    <option key={a.name} value={a.name}>
                      {a.name}
                      {a.installed ? '' : ' (niezainstalowana)'}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
          )}
        </Field>
        {action && !action.installed && <Badge tone="warning">Aplikacja {action.app} nie jest zainstalowana — zainstaluj ją w Marketplace</Badge>}
      </Section>
      <Section title="Parametry">
        <ParamsEditor
          action={action}
          value={(config['params'] && typeof config['params'] === 'object' && !Array.isArray(config['params']) ? config['params'] : {}) as JsonObject}
          onChange={(v) => set('params', v)}
          nodeIds={nodeIds}
        />
      </Section>
      <Section title="Zaawansowane">
        <Field label="Ponowienia przy błędzie">
          {(p) => <Input {...p} type="number" min={0} max={5} value={num(config['retries'])} onChange={(e) => set('retries', e.target.value === '' ? undefined : Number(e.target.value))} />}
        </Field>
        <ArtifactFields config={config} set={set} />
      </Section>
    </>
  );
}

function HumanTaskForm({ config, set, catalog, nodeIds }: FormProps) {
  const assignee = config['assignee'];
  const value =
    assignee === 'starter' ? 'starter' : assignee && typeof assignee === 'object' && !Array.isArray(assignee) ? str((assignee as JsonObject)['id']) : typeof assignee === 'string' ? assignee : '';
  return (
    <Section title="Zadanie">
      <Field label="Tytuł zadania">{(p) => <Input {...p} value={str(config['title'])} placeholder="Wdróż {{task.title}}" onChange={(e) => set('title', e.target.value)} />}</Field>
      <TemplateArea label="Instrukcja" value={str(config['instruction'])} onChange={(v) => set('instruction', v)} nodeIds={nodeIds} rows={4} />
      <Field label="Przypisz do">
        {(p) => (
          <Select {...p} value={value} onChange={(e) => set('assignee', e.target.value === '' ? undefined : e.target.value === 'starter' ? 'starter' : { kind: 'user', id: e.target.value })}>
            <option value="">— nikt —</option>
            <option value="starter">Osoba uruchamiająca</option>
            {(catalog?.members ?? []).map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <p className="text-xs text-muted">Krok czeka, aż zadanie trafi do kolumny „Done” (albo ktoś oznaczy krok jako wykonany w podglądzie przebiegu).</p>
    </Section>
  );
}

function EndForm({ config, set }: FormProps) {
  return (
    <Section title="Zakończenie">
      <Field label="Wynik przebiegu">
        {(p) => (
          <Select {...p} value={config['outcome'] === 'failed' ? 'failed' : 'succeeded'} onChange={(e) => set('outcome', e.target.value === 'failed' ? 'failed' : undefined)}>
            <option value="succeeded">Sukces</option>
            <option value="failed">Błąd</option>
          </Select>
        )}
      </Field>
      <Field label="Komunikat">{(p) => <Input {...p} value={str(config['message'])} onChange={(e) => set('message', e.target.value || undefined)} />}</Field>
    </Section>
  );
}

interface FormProps {
  config: JsonObject;
  set: (key: string, value: Json | undefined) => void;
  catalog: Catalog | undefined;
  nodeIds: string[];
  /** approval settings are admin-only for this node */
  locked?: boolean;
}

const FORMS: Partial<Record<WorkflowNodeKind, (p: FormProps) => ReactNode>> = {
  agent: AgentForm,
  approval: ApprovalForm,
  condition: ConditionForm,
  action: ActionForm,
  human_task: HumanTaskForm,
  end: EndForm,
};

export function NodeConfigPanel({
  node,
  catalog,
  nodeIds,
  incomingCount,
  onChange,
  onDelete,
  onClose,
  readOnly,
  locked,
}: {
  node: HiveFlowNode;
  catalog: Catalog | undefined;
  nodeIds: string[];
  incomingCount: number;
  onChange: (patch: { label?: string; config?: JsonObject }) => void;
  onDelete: () => void;
  onClose: () => void;
  readOnly?: boolean;
  /** a saved approval gate edited by a non-admin: its settings and removal are locked */
  locked?: boolean;
}) {
  const meta = NODE_KIND_META[node.data.kind];
  const Icon = meta.icon;
  const config = node.data.config;
  // several set() calls in one handler build on each other (not on the stale render's config)
  let pending: JsonObject | null = null;
  const set = (key: string, value: Json | undefined) => {
    const next: JsonObject = { ...(pending ?? config) };
    if (value === undefined) delete next[key];
    else next[key] = value;
    pending = next;
    onChange({ config: next });
  };
  const Form = FORMS[node.data.kind];
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-2.5 border-b border-border px-4 py-3">
        <span className={cn('grid size-8 place-items-center rounded-lg [&>svg]:size-4', meta.chip)}>
          <Icon />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">{meta.label}</div>
          <div className="truncate font-mono text-[11px] text-subtle">{node.id}</div>
        </div>
        {!readOnly && !locked && (
          <Button variant="ghost" size="icon-sm" onClick={onDelete} aria-label="Usuń węzeł" title="Usuń węzeł">
            <Trash2 className="size-4" />
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Zamknij panel">
          <X className="size-4" />
        </Button>
      </header>
      <fieldset disabled={readOnly} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 scrollbar-thin">
        {node.data.issues?.length ? (
          <ul className="space-y-1">
            {node.data.issues.map((i, k) => (
              <li key={k} className={cn('rounded-md px-2.5 py-1.5 text-xs', i.level === 'error' ? 'bg-danger-soft text-danger' : 'bg-accent-soft text-warning')}>
                {i.message}
              </li>
            ))}
          </ul>
        ) : null}
        <Section title="Ogólne">
          <Field label="Nazwa">{(p) => <Input {...p} value={node.data.label} onChange={(e) => onChange({ label: e.target.value })} />}</Field>
        </Section>
        {Form ? (
          <Form config={config} set={set} catalog={catalog} nodeIds={nodeIds.filter((id) => id !== node.id)} locked={!!locked} />
        ) : (
          <p className="text-sm text-muted">{meta.description}. Ten węzeł nie ma ustawień.</p>
        )}
        {incomingCount > 1 && (
          <Section title="Łączenie ścieżek">
            <Select aria-label="Łączenie ścieżek" value={config['join'] === 'any' ? 'any' : 'all'} onChange={(e) => set('join', e.target.value === 'any' ? 'any' : undefined)}>
              <option value="all">Czekaj na wszystkie aktywne ścieżki</option>
              <option value="any">Startuj po pierwszej ścieżce</option>
            </Select>
          </Section>
        )}
      </fieldset>
    </div>
  );
}

export function EdgeConfigPanel({
  edge,
  sourceKind,
  onChange,
  onDelete,
  onClose,
  readOnly,
  locked,
}: {
  edge: HiveFlowEdge;
  sourceKind: WorkflowNodeKind | undefined;
  onChange: (patch: { condition?: string; customLabel?: string }) => void;
  onDelete: () => void;
  onClose: () => void;
  readOnly?: boolean;
  /** a decision path of a saved gate, edited by a non-admin */
  locked?: boolean;
}) {
  const condition = edge.data?.condition ?? '';
  const kind = edgeKind({ condition }, sourceKind);
  const presets: { value: string; label: string }[] =
    sourceKind === 'approval'
      ? [
          { value: 'approve', label: 'Zatwierdzono' },
          { value: 'reject', label: 'Odrzucono' },
        ]
      : sourceKind === 'condition'
        ? [
            { value: 'true', label: 'Tak' },
            { value: 'false', label: 'Nie' },
          ]
        : [{ value: '', label: 'Zawsze' }];
  presets.push({ value: 'else', label: 'Inaczej (gdy żadna inna)' });
  const isPreset = presets.some((p) => p.value === condition) || (condition === '' && sourceKind !== 'condition');
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">Połączenie</div>
          <div className="truncate font-mono text-[11px] text-subtle">
            {edge.source} → {edge.target}
          </div>
        </div>
        {!readOnly && !locked && (
          <Button variant="ghost" size="icon-sm" onClick={onDelete} aria-label="Usuń połączenie">
            <Trash2 className="size-4" />
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Zamknij panel">
          <X className="size-4" />
        </Button>
      </header>
      <fieldset disabled={readOnly || locked} className="space-y-4 overflow-y-auto p-4">
        {locked && <LockNote>{APPROVAL_LOCK_MESSAGE}</LockNote>}
        <Section title="Kiedy przejść">
          <div className="flex flex-wrap gap-1.5">
            {presets.map((p) => (
              <Button
                key={p.value || 'always'}
                size="sm"
                variant={condition === p.value || (p.value === 'approve' && kind === 'approve' && condition === '') ? 'primary' : 'outline'}
                onClick={() => onChange({ condition: p.value })}
              >
                {p.label}
              </Button>
            ))}
            <Button size="sm" variant={!isPreset ? 'primary' : 'outline'} onClick={() => onChange({ condition: isPreset ? 'context.x == 1' : condition })}>
              Wyrażenie…
            </Button>
          </div>
          {!isPreset && (
            <Field label="Wyrażenie" help="Dostępne: output, decision, result, comment, steps, context, task…">
              {(p) => <Input {...p} className="font-mono text-[13px]" value={condition} onChange={(e) => onChange({ condition: e.target.value })} />}
            </Field>
          )}
        </Section>
        <Section title="Etykieta">
          <Field label="Własna etykieta" help="Domyślnie wynika z warunku.">
            {(p) => <Input {...p} value={edge.data?.customLabel ?? ''} onChange={(e) => onChange({ customLabel: e.target.value })} />}
          </Field>
        </Section>
      </fieldset>
    </div>
  );
}
