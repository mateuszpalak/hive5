import { useEffect, useState } from 'react';
import { Gauge } from 'lucide-react';
import {
  DEFAULT_FLOW_BUDGET,
  DEFAULT_TOOL_APPROVAL_POLICY,
  FLOW_BUDGET_BOUNDS,
  type DecideAndReportSettings,
  type FlowBudget,
  type Id,
  type LongFlowSettingsInput,
  type ToolApprovalPolicy,
  type WorkflowLongFlowDefault,
} from '@hive/contracts';
import { Badge, Button, Dialog, Field, Input, Select, Switch, toast } from '@/ui';
import { useSetWorkflowLongFlow } from './api';
import { workflowsMessages } from './messages';

const { t: tr } = workflowsMessages;

/**
 * PLQ-561 (D57) part 5: "Decide and report" in workflows. The form behind the workflow's default
 * (editor) and behind a run's start (StartRunDialog). A flow budget is always part of switching it
 * on (pre-filled with the D57 defaults); the plan-first question must be answered.
 */
export interface LongFlowDraft {
  on: boolean;
  budget: FlowBudget;
  toolApprovalPolicy: ToolApprovalPolicy;
  planFirstAtStart: boolean;
  /** D19: when the flow parks at the payer's limit, resume by itself after the window resets */
  resumeAfterReset: boolean;
}

export function longFlowDraft(settings: DecideAndReportSettings | null | undefined): LongFlowDraft {
  return settings
    ? { on: true, budget: { ...settings.budget }, toolApprovalPolicy: settings.toolApprovalPolicy, planFirstAtStart: settings.planFirstAtStart, resumeAfterReset: settings.resumeAfterReset }
    : { on: false, budget: { ...DEFAULT_FLOW_BUDGET }, toolApprovalPolicy: DEFAULT_TOOL_APPROVAL_POLICY, planFirstAtStart: true, resumeAfterReset: false };
}

/** the request body for the draft: `{ mode: 'ask' }` when off */
export function longFlowSettingsOf(draft: LongFlowDraft): LongFlowSettingsInput {
  if (!draft.on) return { mode: 'ask' };
  return { mode: 'decide_and_report', budget: draft.budget, toolApprovalPolicy: draft.toolApprovalPolicy, planFirstAtStart: draft.planFirstAtStart, resumeAfterReset: draft.resumeAfterReset };
}

/** budget fields outside their bounds (the server refuses them too) */
export function invalidBudgetFields(budget: FlowBudget): (keyof FlowBudget)[] {
  return (Object.keys(FLOW_BUDGET_BOUNDS) as (keyof FlowBudget)[]).filter((k) => {
    const v = budget[k];
    const b = FLOW_BUDGET_BOUNDS[k];
    return !Number.isInteger(v) || v < b.min || v > b.max;
  });
}

/** "Decides on its own": a caution chip, never amber (amber is only "waiting for a person", D15) */
export function LongFlowChip() {
  return (
    <Badge tone="warning" title={tr('longFlow.chipHelp')}>
      {tr('longFlow.chip')}
    </Badge>
  );
}

const BUDGET_FIELDS: { key: keyof FlowBudget; label: () => string }[] = [
  { key: 'maxUnreviewedDecisions', label: () => tr('longFlow.maxDecisions') },
  { key: 'maxRuns', label: () => tr('longFlow.maxRuns') },
  { key: 'maxWindowSharePercent', label: () => tr('longFlow.maxWindow') },
  { key: 'maxDurationHours', label: () => tr('longFlow.maxHours') },
];

export function LongFlowFields({ value, onChange, disabled }: { value: LongFlowDraft; onChange: (next: LongFlowDraft) => void; disabled?: boolean }) {
  const invalid = new Set(invalidBudgetFields(value.budget));
  return (
    <div className="space-y-3">
      <label className="flex min-h-control-md items-center justify-between gap-3">
        <span className="min-w-0">
          <span className="block text-sm font-medium text-fg">{tr('longFlow.switch')}</span>
          <span className="block text-xs text-muted">{tr('longFlow.switchHelp')}</span>
        </span>
        <Switch checked={value.on} disabled={disabled} label={tr('longFlow.switch')} onChange={(on) => onChange({ ...value, on })} />
      </label>
      {value.on && (
        <div className="space-y-3 rounded-lg border border-border bg-surface-2 p-3">
          <p className="text-xs leading-relaxed text-muted">{tr('longFlow.whatStaysHuman')}</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {BUDGET_FIELDS.map((f) => (
              <Field key={f.key} label={f.label()} error={invalid.has(f.key) ? tr('longFlow.between', { min: FLOW_BUDGET_BOUNDS[f.key].min, max: FLOW_BUDGET_BOUNDS[f.key].max }) : undefined}>
                {(p) => (
                  <Input
                    {...p}
                    type="number"
                    inputMode="numeric"
                    min={FLOW_BUDGET_BOUNDS[f.key].min}
                    max={FLOW_BUDGET_BOUNDS[f.key].max}
                    disabled={disabled}
                    value={String(value.budget[f.key])}
                    onChange={(e) => onChange({ ...value, budget: { ...value.budget, [f.key]: Number(e.target.value) } })}
                  />
                )}
              </Field>
            ))}
          </div>
          <Field label={tr('longFlow.toolApprovals')}>
            {(p) => (
              <Select
                {...p}
                disabled={disabled}
                value={value.toolApprovalPolicy}
                onChange={(e) => onChange({ ...value, toolApprovalPolicy: e.target.value === 'refuse_after_15m' ? 'refuse_after_15m' : 'wait' })}
              >
                <option value="wait">{tr('longFlow.toolWait')}</option>
                <option value="refuse_after_15m">{tr('longFlow.toolRefuse')}</option>
              </Select>
            )}
          </Field>
          <Field label={tr('longFlow.planFirst')} help={tr('longFlow.planFirstHelp')}>
            {(p) => (
              <Select {...p} disabled={disabled} value={value.planFirstAtStart ? 'yes' : 'no'} onChange={(e) => onChange({ ...value, planFirstAtStart: e.target.value === 'yes' })}>
                <option value="yes">{tr('longFlow.planFirstYes')}</option>
                <option value="no">{tr('longFlow.planFirstNo')}</option>
              </Select>
            )}
          </Field>
          <label className="flex min-h-control-md items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              className="mt-1 size-4 shrink-0 accent-accent"
              disabled={disabled}
              checked={value.resumeAfterReset}
              onChange={(e) => onChange({ ...value, resumeAfterReset: e.target.checked })}
            />
            <span>
              <span className="block font-medium text-fg">{tr('longFlow.resumeAfterReset')}</span>
              <span className="block text-xs text-muted">{tr('longFlow.resumeAfterResetHelp')}</span>
            </span>
          </label>
        </div>
      )}
    </div>
  );
}

/** The workflow's default, from the editor toolbar. Only the author or an admin can change it. */
export function LongFlowDialog({
  open,
  onClose,
  workflowId,
  current,
  canEdit,
}: {
  open: boolean;
  onClose: () => void;
  workflowId: Id;
  current: WorkflowLongFlowDefault | null | undefined;
  canEdit: boolean;
}) {
  const [draft, setDraft] = useState<LongFlowDraft>(() => longFlowDraft(current?.settings));
  const save = useSetWorkflowLongFlow(workflowId);
  useEffect(() => {
    if (open) setDraft(longFlowDraft(current?.settings));
  }, [open, current]);
  const invalid = draft.on && invalidBudgetFields(draft.budget).length > 0;
  const submit = async () => {
    try {
      await save.mutateAsync(longFlowSettingsOf(draft));
      toast.success(draft.on ? tr('longFlow.savedOn') : tr('longFlow.savedOff'));
      onClose();
    } catch (err) {
      toast.error(tr('couldNotSave'), { description: (err as Error).message });
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tr('longFlow.dialogTitle')}
      description={tr('longFlow.dialogDescription')}
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {tr('cancel')}
          </Button>
          {canEdit && (
            <Button variant="primary" icon={<Gauge className="size-4" />} loading={save.isPending} disabled={invalid} onClick={() => void submit()}>
              {tr('save')}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-3">
        {!canEdit && <p className="rounded-lg bg-surface-2 p-2.5 text-xs text-muted">{tr('longFlow.authorOrAdmin')}</p>}
        <LongFlowFields value={draft} onChange={setDraft} disabled={!canEdit} />
        <p className="text-xs leading-relaxed text-muted">{tr('longFlow.unattendedNote')}</p>
      </div>
    </Dialog>
  );
}
