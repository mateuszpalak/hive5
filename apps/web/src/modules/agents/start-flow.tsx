import { useId } from 'react';
import {
  canEnableDecideAndReport,
  DEFAULT_FLOW_BUDGET,
  DEFAULT_TOOL_APPROVAL_POLICY,
  FLOW_BUDGET_BOUNDS,
  flowBudgetSchema,
  type FlowBudget,
  type LongFlowSettings,
  type ToolApprovalPolicy,
} from '@hive/contracts';
import { ApiError, useServerCapability, useSession } from '@/shell';
import { cn, Field, Input, Select, Switch } from '@/ui';
import { startFlowMessages } from './start-flow.messages';

const { t } = startFlowMessages;

/**
 * PLQ-561 (D57): "Decide and report" on the form that starts an agent run by hand. Off by
 * default; when on, it needs a flow budget (pre-filled with the D57 defaults), an answer to
 * "Plan first, then no stops?" and the tool approval policy. The server checks again who may
 * switch it on (the payer or an admin, app session) and validates the settings.
 */

type BudgetKey = keyof FlowBudget;
const BUDGET_KEYS = ['maxUnreviewedDecisions', 'maxRuns', 'maxWindowSharePercent', 'maxDurationHours'] as const satisfies readonly BudgetKey[];

export interface DecideAndReportDraft {
  on: boolean;
  /** the inputs as typed (validated on the way out) */
  budget: Record<BudgetKey, string>;
  /** the answer to "Plan first, then no stops?"; null = not answered yet */
  planFirst: boolean | null;
  toolApprovalPolicy: ToolApprovalPolicy;
  resumeAfterReset: boolean;
}

export function initialDecideAndReportDraft(): DecideAndReportDraft {
  return {
    on: false,
    budget: {
      maxUnreviewedDecisions: String(DEFAULT_FLOW_BUDGET.maxUnreviewedDecisions),
      maxRuns: String(DEFAULT_FLOW_BUDGET.maxRuns),
      maxWindowSharePercent: String(DEFAULT_FLOW_BUDGET.maxWindowSharePercent),
      maxDurationHours: String(DEFAULT_FLOW_BUDGET.maxDurationHours),
    },
    planFirst: null,
    toolApprovalPolicy: DEFAULT_TOOL_APPROVAL_POLICY,
    resumeAfterReset: false,
  };
}

/** What the plan question shows for the context of the run. */
export interface PlanContext {
  /** "Plan first" is already on for this run (the agent's default or the form's checkbox): preselect yes */
  defaultOn: boolean;
  /** the agent always plans first: "No" would not switch it off (D35), so it is not offered */
  locked: boolean;
  /** the provider cannot plan first: "Yes" is not offered */
  unsupported: boolean;
}

/** The effective answer: the person's own, else yes when plan first is already on (or locked). */
export function planAnswer(draft: DecideAndReportDraft, plan: PlanContext): boolean | null {
  if (plan.locked) return true;
  if (plan.unsupported) return draft.planFirst === false ? false : null;
  return draft.planFirst ?? (plan.defaultOn ? true : null);
}

export interface DecideAndReportCheck {
  errors: Partial<Record<BudgetKey | 'planFirst', string>>;
  /** the `longFlow` body field; undefined when the mode is off (absent = `ask`) or the draft is invalid */
  settings?: LongFlowSettings;
}

function parseLimit(raw: string, key: BudgetKey): number | null {
  const { min, max } = FLOW_BUDGET_BOUNDS[key];
  if (!/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n >= min && n <= max ? n : null;
}

export function checkDecideAndReport(draft: DecideAndReportDraft, plan: PlanContext): DecideAndReportCheck {
  if (!draft.on) return { errors: {} };
  const errors: DecideAndReportCheck['errors'] = {};
  const budget: Partial<FlowBudget> = {};
  for (const key of BUDGET_KEYS) {
    const n = parseLimit(draft.budget[key], key);
    if (n === null) errors[key] = t('budget.range', FLOW_BUDGET_BOUNDS[key]);
    else budget[key] = n;
  }
  const planFirstAtStart = planAnswer(draft, plan);
  if (planFirstAtStart === null) errors.planFirst = t('planRequired');
  const parsed = flowBudgetSchema.safeParse(budget);
  if (Object.keys(errors).length || !parsed.success || planFirstAtStart === null) return { errors };
  return {
    errors,
    settings: { mode: 'decide_and_report', budget: parsed.data, toolApprovalPolicy: draft.toolApprovalPolicy, planFirstAtStart, resumeAfterReset: draft.resumeAfterReset },
  };
}

/**
 * Whether this person may switch the mode on here: the server has the capability, and the person
 * starting a run by hand is its payer (D9: the caller pays), which `canEnableDecideAndReport`
 * accepts for any org member; admins may too.
 */
export function useDecideAndReportAvailable(): boolean {
  const supported = useServerCapability('decide-and-report') === true;
  const { user, org } = useSession();
  if (!supported) return false;
  return canEnableDecideAndReport({ enabledBy: user.id, via: 'app', payerId: user.id, role: org.role }).ok;
}

/** A refusal of the server (403 who may, 400 settings) as a clear message, or null for other errors. */
export function decideAndReportError(err: unknown): { title: string; description: string } | null {
  if (!(err instanceof ApiError)) return null;
  if (err.status === 403) return { title: t('refusedTitle'), description: err.message || t('refusedBody') };
  // a schema error (`validation_failed`) says only "Invalid data": name what to check instead
  if (err.status === 400) return { title: t('rejectedTitle'), description: err.code === 'validation_failed' || !err.message ? t('rejectedBody') : err.message };
  return null;
}

export function DecideAndReportFields({
  draft,
  onChange,
  plan,
  errors,
}: {
  draft: DecideAndReportDraft;
  onChange: (next: DecideAndReportDraft) => void;
  plan: PlanContext;
  errors: DecideAndReportCheck['errors'];
}) {
  const ids = useId();
  const set = (patch: Partial<DecideAndReportDraft>) => onChange({ ...draft, ...patch });
  const answer = planAnswer(draft, plan);
  const labels: Record<BudgetKey, { label: string; help?: string }> = {
    maxUnreviewedDecisions: { label: t('budget.decisions') },
    maxRuns: { label: t('budget.runs') },
    maxWindowSharePercent: { label: t('budget.window'), help: t('budget.windowHelp') },
    maxDurationHours: { label: t('budget.hours'), help: t('budget.hoursHelp') },
  };
  return (
    <section className="rounded-lg border border-border bg-surface-2" aria-labelledby={`${ids}-title`}>
      <label className="flex min-h-control-lg cursor-pointer items-start gap-3 px-3 py-2.5">
        <span className="min-w-0 flex-1">
          <span id={`${ids}-title`} className="block text-sm font-medium text-fg">
            {t('title')}
          </span>
          <span className="block text-xs text-muted">{t('hint')}</span>
        </span>
        <span className="flex h-control-sm items-center pointer-coarse:h-control-md">
          <Switch checked={draft.on} onChange={(on) => set({ on })} label={t('title')} />
        </span>
      </label>
      {draft.on && (
        <div className="space-y-4 border-t border-border px-3 pt-3 pb-3">
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-fg">{t('budget')}</legend>
            <p className="text-xs text-muted">{t('budgetHint')}</p>
            <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-4">
              {BUDGET_KEYS.map((key) => (
                <Field key={key} label={labels[key].label} help={labels[key].help} error={errors[key]}>
                  {(p) => (
                    <Input
                      {...p}
                      type="number"
                      inputMode="numeric"
                      min={FLOW_BUDGET_BOUNDS[key].min}
                      max={FLOW_BUDGET_BOUNDS[key].max}
                      step={1}
                      value={draft.budget[key]}
                      onChange={(e) => set({ budget: { ...draft.budget, [key]: e.target.value } })}
                    />
                  )}
                </Field>
              ))}
            </div>
          </fieldset>

          <fieldset className="space-y-2" aria-describedby={errors.planFirst ? `${ids}-plan-err` : undefined}>
            <legend className="text-sm font-medium text-fg">{t('planQuestion')}</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {(
                [
                  [true, t('planYes'), plan.unsupported],
                  [false, t('planNo'), plan.locked],
                ] as const
              ).map(([value, label, disabled]) => (
                <label key={String(value)} className={cn('inline-flex h-control-md items-center gap-2 text-sm', disabled ? 'cursor-not-allowed text-muted' : 'cursor-pointer')}>
                  <input type="radio" name={`${ids}-plan`} className="size-4 accent-accent" checked={answer === value} disabled={disabled} onChange={() => set({ planFirst: value })} />
                  {label}
                </label>
              ))}
            </div>
            {plan.locked && <p className="text-xs text-muted">{t('planAlways')}</p>}
            {plan.unsupported && <p className="text-xs text-muted">{t('planUnsupported')}</p>}
            {errors.planFirst && (
              <p id={`${ids}-plan-err`} className="text-xs text-muted">
                {errors.planFirst}
              </p>
            )}
          </fieldset>

          <Field label={t('toolApprovals')} help={t('toolApprovalsNote')} className="max-w-md">
            {(p) => (
              <Select {...p} value={draft.toolApprovalPolicy} onChange={(e) => set({ toolApprovalPolicy: e.target.value as ToolApprovalPolicy })}>
                <option value="wait">{t('toolApprovals.wait')}</option>
                <option value="refuse_after_15m">{t('toolApprovals.refuse')}</option>
              </Select>
            )}
          </Field>

          <label className="flex min-h-control-md cursor-pointer items-start gap-2 text-sm">
            <input type="checkbox" className="mt-3 size-4 shrink-0 accent-accent" checked={draft.resumeAfterReset} onChange={(e) => set({ resumeAfterReset: e.target.checked })} />
            <span className="py-2.5">
              <span className="block text-fg">{t('resumeAfterReset')}</span>
              <span className="block text-xs text-muted">{t('resumeAfterResetHint')}</span>
            </span>
          </label>
        </div>
      )}
    </section>
  );
}
