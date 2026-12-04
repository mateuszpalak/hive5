import { useId } from 'react';
import { DEFAULT_FLOW_BUDGET, DEFAULT_TOOL_APPROVAL_POLICY, FLOW_BUDGET_BOUNDS, flowBudgetSchema, type DecideAndReportSettings, type FlowBudget, type ToolApprovalPolicy } from '@hive/contracts';
import { cn, Field, Input, Select, Switch } from '@/ui';
import { decideAndReportMessages } from './decide-and-report.messages';

const { t } = decideAndReportMessages;

/**
 * PLQ-600 (PLQ-596 e1, D57): the one "Decide and report" form. The agent start form and the
 * workflow default and start dialogs use it, with one set of strings and the same defaults: off,
 * the D57 flow budget, "plan first" on, tool approvals wait for a person, no resume after reset.
 * Who may switch it on is checked by the server (the payer or an admin, app session).
 */

type BudgetKey = keyof FlowBudget;
const BUDGET_KEYS = ['maxUnreviewedDecisions', 'maxRuns', 'maxWindowSharePercent', 'maxDurationHours'] as const satisfies readonly BudgetKey[];

export interface DecideAndReportDraft {
  on: boolean;
  /** the inputs as typed (validated by `checkDecideAndReport`) */
  budget: Record<BudgetKey, string>;
  /** the answer to "Plan first, then no stops?"; yes by default (PLQ-596 e1) */
  planFirst: boolean;
  toolApprovalPolicy: ToolApprovalPolicy;
  /** D19: when the flow parks at the payer's limit, resume by itself after the window resets */
  resumeAfterReset: boolean;
}

/** The draft for saved settings (switched on), or the defaults (switched off) when there are none. */
export function decideAndReportDraft(settings?: DecideAndReportSettings | null): DecideAndReportDraft {
  const budget = settings?.budget ?? DEFAULT_FLOW_BUDGET;
  return {
    on: Boolean(settings),
    budget: {
      maxUnreviewedDecisions: String(budget.maxUnreviewedDecisions),
      maxRuns: String(budget.maxRuns),
      maxWindowSharePercent: String(budget.maxWindowSharePercent),
      maxDurationHours: String(budget.maxDurationHours),
    },
    planFirst: settings?.planFirstAtStart ?? true,
    toolApprovalPolicy: settings?.toolApprovalPolicy ?? DEFAULT_TOOL_APPROVAL_POLICY,
    resumeAfterReset: settings?.resumeAfterReset ?? false,
  };
}

/** What the plan question can offer for the agent of the run (a workflow has no such limits). */
export interface PlanContext {
  /** the agent always plans first: "No" would not switch it off (D35), so it is not offered */
  locked: boolean;
  /** the provider cannot plan first: "Yes" is not offered */
  unsupported: boolean;
}

const FREE_PLAN: PlanContext = { locked: false, unsupported: false };

/** The effective answer: forced by the agent when it always plans first or cannot, else the person's. */
export function planAnswer(draft: DecideAndReportDraft, plan: PlanContext = FREE_PLAN): boolean {
  if (plan.locked) return true;
  if (plan.unsupported) return false;
  return draft.planFirst;
}

export interface DecideAndReportCheck {
  errors: Partial<Record<BudgetKey, string>>;
  /** the settings to send; undefined when the mode is off or the draft is invalid */
  settings?: DecideAndReportSettings;
}

function parseLimit(raw: string, key: BudgetKey): number | null {
  const { min, max } = FLOW_BUDGET_BOUNDS[key];
  if (!/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n >= min && n <= max ? n : null;
}

export function checkDecideAndReport(draft: DecideAndReportDraft, plan: PlanContext = FREE_PLAN): DecideAndReportCheck {
  if (!draft.on) return { errors: {} };
  const errors: DecideAndReportCheck['errors'] = {};
  const budget: Partial<FlowBudget> = {};
  for (const key of BUDGET_KEYS) {
    const n = parseLimit(draft.budget[key], key);
    if (n === null) errors[key] = t('budget.range', FLOW_BUDGET_BOUNDS[key]);
    else budget[key] = n;
  }
  const parsed = flowBudgetSchema.safeParse(budget);
  if (Object.keys(errors).length || !parsed.success) return { errors };
  return {
    errors,
    settings: { mode: 'decide_and_report', budget: parsed.data, toolApprovalPolicy: draft.toolApprovalPolicy, planFirstAtStart: planAnswer(draft, plan), resumeAfterReset: draft.resumeAfterReset },
  };
}

export function DecideAndReportFields({
  draft,
  onChange,
  plan = FREE_PLAN,
  errors,
  disabled = false,
}: {
  draft: DecideAndReportDraft;
  onChange: (next: DecideAndReportDraft) => void;
  plan?: PlanContext;
  errors: DecideAndReportCheck['errors'];
  /** read only (e.g. a workflow default that only its author or an admin may change) */
  disabled?: boolean;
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
    <section className="@container rounded-lg border border-border bg-surface-2" aria-labelledby={`${ids}-title`}>
      <label className={cn('flex min-h-control-lg items-start gap-3 px-3 py-2.5', disabled ? 'cursor-not-allowed' : 'cursor-pointer')}>
        <span className="min-w-0 flex-1">
          <span id={`${ids}-title`} className="block text-sm font-medium text-fg">
            {t('title')}
          </span>
          <span className="block text-xs text-muted">{t('hint')}</span>
        </span>
        <span className="flex h-control-sm items-center pointer-coarse:h-control-md">
          <Switch checked={draft.on} disabled={disabled} onChange={(on) => set({ on })} label={t('title')} />
        </span>
      </label>
      {draft.on && (
        <div className="space-y-4 border-t border-border px-3 pt-3 pb-3">
          <fieldset className="space-y-2" disabled={disabled}>
            <legend className="text-sm font-medium text-fg">{t('budget')}</legend>
            <p className="text-xs text-muted">{t('budgetHint')}</p>
            <div className="grid grid-cols-1 gap-3 @sm:grid-cols-2 @3xl:grid-cols-4">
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
                      disabled={disabled}
                      value={draft.budget[key]}
                      onChange={(e) => set({ budget: { ...draft.budget, [key]: e.target.value } })}
                    />
                  )}
                </Field>
              ))}
            </div>
          </fieldset>

          <fieldset className="space-y-2" disabled={disabled}>
            <legend className="text-sm font-medium text-fg">{t('planQuestion')}</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {(
                [
                  [true, t('planYes'), plan.unsupported],
                  [false, t('planNo'), plan.locked],
                ] as const
              ).map(([value, label, off]) => (
                <label key={String(value)} className={cn('inline-flex h-control-md items-center gap-2 text-sm', off || disabled ? 'cursor-not-allowed text-muted' : 'cursor-pointer')}>
                  <input type="radio" name={`${ids}-plan`} className="size-4 accent-accent" checked={answer === value} disabled={off || disabled} onChange={() => set({ planFirst: value })} />
                  {label}
                </label>
              ))}
            </div>
            <p className="text-xs text-muted">{plan.locked ? t('planAlways') : plan.unsupported ? t('planUnsupported') : t('planHelp')}</p>
          </fieldset>

          <Field label={t('toolApprovals')} help={t('toolApprovalsNote')} className="max-w-md">
            {(p) => (
              <Select {...p} disabled={disabled} value={draft.toolApprovalPolicy} onChange={(e) => set({ toolApprovalPolicy: e.target.value === 'refuse_after_15m' ? 'refuse_after_15m' : 'wait' })}>
                <option value="wait">{t('toolApprovals.wait')}</option>
                <option value="refuse_after_15m">{t('toolApprovals.refuse')}</option>
              </Select>
            )}
          </Field>

          <label className={cn('flex min-h-control-md items-start gap-2 text-sm', disabled ? 'cursor-not-allowed' : 'cursor-pointer')}>
            <input type="checkbox" className="mt-3 size-4 shrink-0 accent-accent" disabled={disabled} checked={draft.resumeAfterReset} onChange={(e) => set({ resumeAfterReset: e.target.checked })} />
            <span className="py-2.5">
              <span className="block text-fg">{t('resumeAfterReset')}</span>
              <span className="block text-xs text-muted">{t('resumeAfterResetHint')}</span>
            </span>
          </label>

          <p className="text-xs text-muted">{t('irreversible')}</p>
        </div>
      )}
    </section>
  );
}
