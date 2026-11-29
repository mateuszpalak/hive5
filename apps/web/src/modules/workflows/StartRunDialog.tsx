import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { ChevronRight, Play, Plus, Trash2 } from 'lucide-react';
import type { Id, Json, JsonObject, WorkflowGraph } from '@hive/contracts';
import { useSession } from '@/shell';
import { Button, Dialog, Field, Input, Select, Textarea, toast } from '@/ui';
import { useProjectTasks, useStartRun } from './api';

interface Row {
  key: string;
  value: string;
  /** declared by the start node (`config.inputs`) */
  label?: string;
  required?: boolean;
}

export interface StartInput {
  key: string;
  label: string;
  required: boolean;
}

/** Inputs declared on start nodes (catalog workflows: `data.inputs: [{ key, label, required }]`). */
export function startInputs(graph: WorkflowGraph | undefined): StartInput[] {
  const out: StartInput[] = [];
  for (const n of graph?.nodes ?? []) {
    if (n.kind !== 'start' || !Array.isArray(n.config['inputs'])) continue;
    for (const i of n.config['inputs']) {
      if (!i || typeof i !== 'object' || Array.isArray(i) || typeof i['key'] !== 'string' || !i['key']) continue;
      out.push({ key: i['key'], label: typeof i['label'] === 'string' && i['label'] ? i['label'] : i['key'], required: i['required'] === true });
    }
  }
  return out;
}

function initialRows(inputs: StartInput[]): Row[] {
  return inputs.length ? inputs.map((i) => ({ key: i.key, value: '', label: i.label, required: i.required })) : [{ key: '', value: '' }];
}

/** Parse "42" → 42, "true" → true, JSON objects/arrays, otherwise keep the string. */
export function parseContextValue(raw: string): Json {
  const v = raw.trim();
  if (v === '') return '';
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v === 'null') return null;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if ((v.startsWith('{') && v.endsWith('}')) || (v.startsWith('[') && v.endsWith(']'))) {
    try {
      return JSON.parse(v) as Json;
    } catch {
      return raw;
    }
  }
  return raw;
}

export function rowsToContext(rows: Row[]): JsonObject {
  const out: JsonObject = {};
  for (const r of rows) if (r.key.trim()) out[r.key.trim()] = parseContextValue(r.value);
  return out;
}

/** Run launcher: project, optional task (its title/description become {{task.*}}), extra context. */
export function StartRunDialog({
  open,
  onClose,
  workflow,
  initialTaskId,
}: {
  open: boolean;
  onClose: () => void;
  workflow: { id: Id; name: string; projectId: Id | null; graph?: WorkflowGraph };
  initialTaskId?: string | undefined;
}) {
  const inputs = startInputs(workflow.graph);
  const { projects, project } = useSession();
  const navigate = useNavigate();
  const [projectId, setProjectId] = useState<Id | ''>(workflow.projectId ?? project?.id ?? '');
  const [taskId, setTaskId] = useState(initialTaskId ?? '');
  const [rows, setRows] = useState<Row[]>(() => initialRows(inputs));
  const [mode, setMode] = useState<'rows' | 'json'>('rows');
  const [json, setJson] = useState('{\n  \n}');
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const tasks = useProjectTasks(projectId || null);
  const start = useStartRun();

  useEffect(() => {
    if (open) {
      setProjectId(workflow.projectId ?? project?.id ?? '');
      setTaskId(initialTaskId ?? '');
      setRows(initialRows(startInputs(workflow.graph)));
    }
  }, [open, workflow.projectId, project?.id, initialTaskId, workflow.graph]);

  const submit = async () => {
    let context: JsonObject;
    if (mode === 'json') {
      try {
        const parsed = JSON.parse(json || '{}') as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Oczekiwano obiektu');
        context = parsed as JsonObject;
      } catch (err) {
        setJsonError(`Niepoprawny JSON: ${(err as Error).message}`);
        setAdvanced(true);
        return;
      }
    } else context = rowsToContext(rows);
    const missing = inputs.filter((i) => i.required && (context[i.key] === undefined || context[i.key] === ''));
    if (missing.length) {
      toast.error('Uzupełnij wymagane dane', { description: missing.map((i) => i.label).join(', ') });
      return;
    }
    try {
      const run = await start.mutateAsync({ workflowId: workflow.id, projectId: projectId || null, taskId: taskId.trim() || null, context });
      toast.success('Uruchomiono workflow', { description: workflow.name });
      onClose();
      void navigate({ to: '/workflows/runs/$runId', params: { runId: run.id } });
    } catch (err) {
      toast.error('Nie udało się uruchomić', { description: (err as Error).message });
    }
  };

  const taskList = tasks.data?.available ? tasks.data.tasks : null;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Uruchom: ${workflow.name}`}
      description="Przebieg ruszy od razu. Agenci dostaną wybrany projekt i zadanie jako kontekst pracy."
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" icon={<Play className="size-4" />} loading={start.isPending} onClick={() => void submit()} data-autofocus>
            Uruchom
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Projekt">
          {(p) => (
            <Select {...p} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">— bez projektu —</option>
              {projects.map((pr) => (
                <option key={pr.id} value={pr.id}>
                  {pr.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Zadanie (opcjonalnie)" help={taskList ? undefined : 'Wklej identyfikator zadania — jego tytuł i opis trafią do kontekstu.'}>
          {(p) =>
            taskList ? (
              <Select {...p} value={taskId} onChange={(e) => setTaskId(e.target.value)}>
                <option value="">— bez zadania —</option>
                {taskId && !taskList.some((t) => t.id === taskId) && <option value={taskId}>{taskId}</option>}
                {taskList.map((t) => (
                  <option key={t.id} value={t.id}>
                    #{t.number} {t.title}
                  </option>
                ))}
              </Select>
            ) : (
              <Input {...p} value={taskId} placeholder="uuid zadania" onChange={(e) => setTaskId(e.target.value)} />
            )
          }
        </Field>
        {mode === 'rows' &&
          rows.map((r, i) =>
            r.label ? (
              <Field key={r.key} label={`${r.label}${r.required ? ' *' : ''}`}>
                {(p) => <Input {...p} value={r.value} onChange={(e) => setRows(rows.map((x, k) => (k === i ? { ...x, value: e.target.value } : x)))} />}
              </Field>
            ) : null,
          )}
        {/* the raw key/value context is for people who write workflows — out of the way by default */}
        <details className="group rounded-lg border border-border" open={advanced} onToggle={(e) => setAdvanced((e.currentTarget as HTMLDetailsElement).open)}>
          <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-4 transition-transform group-open:rotate-90" aria-hidden />
            Zaawansowane
            <span className="font-normal text-subtle">— dodatkowy kontekst przebiegu</span>
          </summary>
          <div className="space-y-2 border-t border-border px-3 pt-2 pb-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-muted">
                Kroki widzą te pola jako <code className="font-mono">{'{{context.klucz}}'}</code>, a wybrane zadanie jako <code className="font-mono">{'{{task.*}}'}</code>.
              </p>
              <div className="flex shrink-0 gap-1">
                <Button size="sm" variant={mode === 'rows' ? 'secondary' : 'ghost'} onClick={() => setMode('rows')}>
                  Pola
                </Button>
                <Button
                  size="sm"
                  variant={mode === 'json' ? 'secondary' : 'ghost'}
                  onClick={() => {
                    setJson(JSON.stringify(rowsToContext(rows), null, 2));
                    setMode('json');
                  }}
                >
                  JSON
                </Button>
              </div>
            </div>
            {mode === 'rows' ? (
              <div className="space-y-2">
                {rows.map((r, i) =>
                  r.label ? null : (
                    <div key={i} className="flex gap-2">
                      <Input
                        aria-label="Klucz"
                        placeholder="klucz"
                        value={r.key}
                        className="w-2/5 font-mono text-[13px]"
                        onChange={(e) => setRows(rows.map((x, k) => (k === i ? { ...x, key: e.target.value } : x)))}
                      />
                      <Input
                        aria-label="Wartość"
                        placeholder="wartość"
                        value={r.value}
                        className="flex-1"
                        onChange={(e) => setRows(rows.map((x, k) => (k === i ? { ...x, value: e.target.value } : x)))}
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label="Usuń pole"
                        onClick={() => setRows(rows.filter((_, k) => k !== i).length ? rows.filter((_, k) => k !== i) : [{ key: '', value: '' }])}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  ),
                )}
                <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => setRows([...rows, { key: '', value: '' }])}>
                  Dodaj pole
                </Button>
              </div>
            ) : (
              <Field label="Kontekst (JSON)" error={jsonError ?? undefined}>
                {(p) => (
                  <Textarea
                    {...p}
                    rows={6}
                    className="font-mono text-[13px]"
                    value={json}
                    onChange={(e) => {
                      setJson(e.target.value);
                      setJsonError(null);
                    }}
                  />
                )}
              </Field>
            )}
          </div>
        </details>
      </div>
    </Dialog>
  );
}
