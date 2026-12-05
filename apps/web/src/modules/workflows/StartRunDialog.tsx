import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { ChevronRight, Play, Plus, Trash2 } from 'lucide-react';
import { jsonObjectSchema, jsonValueSchema, type Id, type Json, type JsonObject, type LongFlowSettingsInput, type WorkflowGraph, type WorkflowLongFlowDefault } from '@hive/contracts';
import { checkDecideAndReport, DecideAndReportFields, decideAndReportMessages, useServerCapability, useSession, type DecideAndReportDraft } from '@/shell';
import { Button, Dialog, Field, Input, Select, Textarea, toast } from '@/ui';
import { useProjectTasks, useStartRun } from './api';
import { longFlowDraft, longFlowSettingsOf } from './LongFlowSettings';
import { workflowsMessages } from './messages';

const { t: tr, rich } = workflowsMessages;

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
    const parsed = parseJson(v);
    return parsed.ok ? parsed.value : raw;
  }
  return raw;
}

function parseJson(text: string): { ok: true; value: Json } | { ok: false; message: string } {
  try {
    const parsed = jsonValueSchema.safeParse(JSON.parse(text));
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, message: parsed.error.message };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/** The "Context (JSON)" field: a JSON object, or a message to show at the field. */
export function parseContextJson(text: string): { ok: true; context: JsonObject } | { ok: false; error: string } {
  const parsed = parseJson(text.trim() || '{}');
  if (!parsed.ok) return { ok: false, error: tr('invalidJson', { message: parsed.message }) };
  const object = jsonObjectSchema.safeParse(parsed.value);
  return object.success ? { ok: true, context: object.data } : { ok: false, error: tr('invalidJson', { message: tr('expectedObject') }) };
}

/**
 * PLQ-561 (D57): what the start sends about "Decide and report". Nothing when the person kept the
 * workflow's default as it is (the server applies it); `{ mode: 'ask' }` to switch it off for this
 * run; the settings when they switched it on or changed them.
 */
export function startLongFlow(draft: DecideAndReportDraft, workflowDefault: WorkflowLongFlowDefault | null | undefined): LongFlowSettingsInput | undefined {
  const chosen = longFlowSettingsOf(draft);
  if (!chosen) return undefined;
  const fallback = longFlowSettingsOf(longFlowDraft(workflowDefault?.settings));
  return JSON.stringify(chosen) === JSON.stringify(fallback) ? undefined : chosen;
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
  workflow: { id: Id; name: string; projectId: Id | null; graph?: WorkflowGraph; longFlow?: WorkflowLongFlowDefault | null };
  initialTaskId?: string | undefined;
}) {
  const longFlowSupported = useServerCapability('workflow-decide-and-report') === true;
  const [longFlow, setLongFlow] = useState<DecideAndReportDraft>(() => longFlowDraft(workflow.longFlow?.settings));
  const longFlowCheck = checkDecideAndReport(longFlow);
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
      setLongFlow(longFlowDraft(workflow.longFlow?.settings));
    }
  }, [open, workflow.projectId, project?.id, initialTaskId, workflow.graph, workflow.longFlow]);

  const submit = async () => {
    let context: JsonObject;
    if (mode === 'json') {
      const parsed = parseContextJson(json);
      if (!parsed.ok) {
        setJsonError(parsed.error);
        setAdvanced(true);
        return;
      }
      context = parsed.context;
    } else context = rowsToContext(rows);
    const missing = inputs.filter((i) => i.required && (context[i.key] === undefined || context[i.key] === ''));
    if (missing.length) {
      toast.error(tr('fillInTheRequiredData'), { description: missing.map((i) => i.label).join(', ') });
      return;
    }
    if (longFlowSupported && longFlow.on && !longFlowCheck.settings) {
      toast.error(decideAndReportMessages.t('invalid'));
      return;
    }
    const chosenLongFlow = longFlowSupported ? startLongFlow(longFlow, workflow.longFlow) : undefined;
    try {
      const run = await start.mutateAsync({
        workflowId: workflow.id,
        projectId: projectId || null,
        taskId: taskId.trim() || null,
        context,
        ...(chosenLongFlow ? { longFlow: chosenLongFlow } : {}),
      });
      toast.success(tr('workflowStarted'), { description: workflow.name });
      onClose();
      void navigate({ to: '/workflows/runs/$runId', params: { runId: run.id } });
    } catch (err) {
      toast.error(tr('couldNotStart'), { description: (err as Error).message });
    }
  };

  const taskList = tasks.data?.available ? tasks.data.tasks : null;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tr('run', { name: workflow.name })}
      description={tr('theRunStartsRightAway')}
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {tr('cancel')}
          </Button>
          <Button variant="primary" icon={<Play className="size-4" />} loading={start.isPending} onClick={() => void submit()} data-autofocus>
            {tr('run2')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={tr('project')}>
          {(p) => (
            <Select {...p} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">{tr('noProject')}</option>
              {projects.map((pr) => (
                <option key={pr.id} value={pr.id}>
                  {pr.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={tr('taskOptional')} help={taskList ? undefined : tr('pasteATaskIdIts')}>
          {(p) =>
            taskList ? (
              <Select {...p} value={taskId} onChange={(e) => setTaskId(e.target.value)}>
                <option value="">{tr('noTask')}</option>
                {taskId && !taskList.some((t) => t.id === taskId) && <option value={taskId}>{taskId}</option>}
                {taskList.map((t) => (
                  <option key={t.id} value={t.id}>
                    #{t.number} {t.title}
                  </option>
                ))}
              </Select>
            ) : (
              <Input {...p} value={taskId} placeholder={tr('taskUuid')} onChange={(e) => setTaskId(e.target.value)} />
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
        {longFlowSupported && (
          <div className="space-y-2">
            <DecideAndReportFields draft={longFlow} onChange={setLongFlow} errors={longFlowCheck.errors} />
            {workflow.longFlow && !longFlow.on && <p className="text-xs text-muted">{tr('longFlow.offForThisRun')}</p>}
          </div>
        )}
        {/* the raw key/value context is for people who write workflows, so out of the way by default */}
        <details className="group rounded-xl bg-fill" open={advanced} onToggle={(e) => setAdvanced((e.currentTarget as HTMLDetailsElement).open)}>
          <summary className="flex min-h-control-lg cursor-pointer list-none items-center gap-1.5 rounded-xl px-3 py-2 text-sm font-medium text-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-4 transition-transform group-open:rotate-90" aria-hidden />
            {tr('advanced')}
            <span className="font-normal text-subtle">{tr('extraContext')}</span>
          </summary>
          <div className="space-y-2 border-t border-border-faint px-3 pt-2 pb-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-muted">
                {rich('fieldsHelp', { context: <code className="font-mono">{`{{context.${tr('keyWord')}}}`}</code>, task: <code className="font-mono">{'{{task.*}}'}</code> })}
              </p>
              <div className="flex shrink-0 gap-1">
                <Button size="sm" variant={mode === 'rows' ? 'secondary' : 'ghost'} onClick={() => setMode('rows')}>
                  {tr('fields')}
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
                        aria-label={tr('key')}
                        placeholder={tr('key2')}
                        value={r.key}
                        className="w-2/5 font-mono text-[13px]"
                        onChange={(e) => setRows(rows.map((x, k) => (k === i ? { ...x, key: e.target.value } : x)))}
                      />
                      <Input
                        aria-label={tr('value')}
                        placeholder={tr('value2')}
                        value={r.value}
                        className="flex-1"
                        onChange={(e) => setRows(rows.map((x, k) => (k === i ? { ...x, value: e.target.value } : x)))}
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={tr('removeField')}
                        onClick={() => setRows(rows.filter((_, k) => k !== i).length ? rows.filter((_, k) => k !== i) : [{ key: '', value: '' }])}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  ),
                )}
                <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => setRows([...rows, { key: '', value: '' }])}>
                  {tr('addField')}
                </Button>
              </div>
            ) : (
              <Field label={tr('contextJson')} error={jsonError ?? undefined}>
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
