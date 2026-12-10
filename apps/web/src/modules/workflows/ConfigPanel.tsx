import type { ReactNode } from 'react';
import { Trash2, X } from 'lucide-react';
import type { Json, JsonObject, WorkflowNodeKind } from '@hive/contracts';
import { Badge, Button, cn, Field, Input, ListGroup, pillClass, Select } from '@/ui';
import { edgeKind, type HiveFlowEdge, type HiveFlowNode } from './graph-utils';
import { NODE_KIND_META } from './meta';
import type { Catalog } from './types';
import { workflowsMessages } from './messages';
import { LockNote, Section, type FormProps } from './config/form-parts';
import { AgentForm } from './config/AgentForm';
import { ApprovalForm, approvalLockMessage } from './config/ApprovalForm';
import { ActionForm } from './config/ActionForm';
import { ConditionForm, DecisionForm, EndForm, HumanTaskForm } from './config/simple-forms';

export { agentChoiceValue } from './config/AgentForm';
export { approvalLockMessage } from './config/ApprovalForm';
export { stepReviewerValue } from './config/StepModelFields';

const { t: tr } = workflowsMessages;

const FORMS: Partial<Record<WorkflowNodeKind, (p: FormProps) => ReactNode>> = {
  agent: AgentForm,
  approval: ApprovalForm,
  condition: ConditionForm,
  action: ActionForm,
  human_task: HumanTaskForm,
  decision: DecisionForm,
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
  locked?: boolean;
}) {
  const meta = NODE_KIND_META[node.data.kind];
  const Icon = meta.icon;
  const config = node.data.config;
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
      <header className="flex items-center gap-2.5 border-b border-border-faint px-4 py-3">
        <span className={cn('grid size-8 place-items-center rounded-lg [&>svg]:size-4', meta.chip)}>
          <Icon />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">{meta.label}</div>
          <div className="truncate font-mono text-[11px] text-subtle">{node.id}</div>
        </div>
        {!readOnly && !locked && (
          <Button variant="ghost" size="icon-sm" onClick={onDelete} aria-label={tr('deleteNode')} title={tr('deleteNode')}>
            <Trash2 className="size-4" />
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={tr('closePanel')}>
          <X className="size-4" />
        </Button>
      </header>
      <fieldset disabled={readOnly} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 scrollbar-thin">
        {node.data.issues?.length ? (
          <ListGroup aria-label={tr('draft.issuesTitle')}>
            {node.data.issues.map((i, k) => (
              <li key={k} className="flex items-start gap-2 px-3 py-2 text-sm text-fg">
                <Badge tone={i.level === 'error' ? 'danger' : 'warning'} className="shrink-0">
                  {i.level === 'error' ? tr('draft.issueError') : tr('draft.issueWarning')}
                </Badge>
                <span className="min-w-0">{i.message}</span>
              </li>
            ))}
          </ListGroup>
        ) : null}
        <Section title={tr('general')}>
          <Field label={tr('name')}>{(p) => <Input {...p} value={node.data.label} onChange={(e) => onChange({ label: e.target.value })} />}</Field>
        </Section>
        {Form ? (
          <Form config={config} set={set} catalog={catalog} nodeIds={nodeIds.filter((id) => id !== node.id)} locked={!!locked} />
        ) : (
          <p className="text-sm text-muted">{tr('thisNodeHasNoSettings', { description: meta.description })}</p>
        )}
        {incomingCount > 1 && (
          <Section title={tr('joiningPaths')}>
            <Select aria-label={tr('joiningPaths')} value={config['join'] === 'any' ? 'any' : 'all'} onChange={(e) => set('join', e.target.value === 'any' ? 'any' : undefined)}>
              <option value="all">{tr('waitForAllActivePaths')}</option>
              <option value="any">{tr('startAfterTheFirstPath')}</option>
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
  locked?: boolean;
}) {
  const condition = edge.data?.condition ?? '';
  const kind = edgeKind({ condition }, sourceKind);
  const presets: { value: string; label: string }[] =
    sourceKind === 'approval'
      ? [
          { value: 'approve', label: tr('approved') },
          { value: 'reject', label: tr('rejected') },
        ]
      : sourceKind === 'condition'
        ? [
            { value: 'true', label: tr('yes') },
            { value: 'false', label: tr('no') },
          ]
        : [{ value: '', label: tr('always') }];
  presets.push({ value: 'else', label: tr('otherwiseWhenNoOtherMatches') });
  const isPreset = presets.some((p) => p.value === condition) || (condition === '' && sourceKind !== 'condition');
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-2 border-b border-border-faint px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">{tr('connection')}</div>
          <div className="truncate font-mono text-[11px] text-subtle">
            {edge.source} → {edge.target}
          </div>
        </div>
        {!readOnly && !locked && (
          <Button variant="ghost" size="icon-sm" onClick={onDelete} aria-label={tr('deleteConnection')}>
            <Trash2 className="size-4" />
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={tr('closePanel')}>
          <X className="size-4" />
        </Button>
      </header>
      <fieldset disabled={readOnly || locked} className="space-y-4 overflow-y-auto p-4">
        {locked && <LockNote>{approvalLockMessage()}</LockNote>}
        {sourceKind === 'decision' ? (
          <Section title={tr('decision.optionEdge')}>
            <p className="text-xs leading-relaxed text-muted">{tr('decision.optionEdgeHelp')}</p>
            <Field label={tr('decision.optionName')}>{(p) => <Input {...p} value={edge.data?.customLabel ?? ''} onChange={(e) => onChange({ customLabel: e.target.value })} />}</Field>
          </Section>
        ) : (
          <>
            <Section title={tr('whenToGoOn')}>
              <div className="flex flex-wrap gap-1.5">
                {presets.map((p) => {
                  const on = condition === p.value || (p.value === 'approve' && kind === 'approve' && condition === '');
                  return (
                    <button key={p.value || 'always'} type="button" aria-pressed={on} className={pillClass(on)} onClick={() => onChange({ condition: p.value })}>
                      {p.label}
                    </button>
                  );
                })}
                <button type="button" aria-pressed={!isPreset} className={pillClass(!isPreset)} onClick={() => onChange({ condition: isPreset ? 'context.x == 1' : condition })}>
                  {tr('expression2')}
                </button>
              </div>
              {!isPreset && (
                <Field label={tr('expression')} help={tr('availableOutputDecisionResultComment')}>
                  {(p) => <Input {...p} className="font-mono text-[13px]" value={condition} onChange={(e) => onChange({ condition: e.target.value })} />}
                </Field>
              )}
            </Section>
            <Section title={tr('label')}>
              <Field label={tr('customLabel')} help={tr('byDefaultItFollowsFrom')}>
                {(p) => <Input {...p} value={edge.data?.customLabel ?? ''} onChange={(e) => onChange({ customLabel: e.target.value })} />}
              </Field>
            </Section>
          </>
        )}
      </fieldset>
    </div>
  );
}
