import type { ReactNode } from 'react';
import { ArrowDown, ArrowUp, Bot, ListChecks, MessageSquare, Plus, Trash2, Workflow } from 'lucide-react';
import { useSession } from '@/shell';
import { Button, Field, Input, Menu, Select, Switch, Textarea } from '@/ui';
import { EntityPicker } from '../components';
import { ACTION_LABEL, PRIORITY_LABEL, emptyAction, type Draft } from '../logic';
import type { ActionKind, AutomationActionDef, AutomationOptions } from '../types';
import { automationsMessages } from '../messages';
import { LabelsInput } from '../LabelsInput';
import { ReplyTargetPicker } from '../ReplyTargetPicker';
import { withAgent } from '../reply-target';
import { FieldErrorText } from './parts';

const { t: tr } = automationsMessages;

const ACTION_ICONS: Record<ActionKind, typeof Bot> = { run_agent: Bot, run_workflow: Workflow, create_task: ListChecks, post_message: MessageSquare };

export function AddActionMenu({ disabled, onAdd }: { disabled: boolean; onAdd: (action: AutomationActionDef) => void }) {
  return (
    <Menu
      align="start"
      items={(Object.keys(ACTION_LABEL) as ActionKind[]).map((kind) => {
        const Icon = ACTION_ICONS[kind];
        return { label: ACTION_LABEL[kind], icon: <Icon />, onSelect: () => onAdd(emptyAction(kind)) };
      })}
      trigger={(p) => (
        <Button {...p} variant="secondary" icon={<Plus className="size-3.5" />} disabled={disabled}>
          {tr('addAction')}
        </Button>
      )}
    />
  );
}

export function ActionCard({
  index,
  count,
  action,
  error,
  options,
  draft,
  warning,
  onChange,
  onRemove,
  onMove,
}: {
  index: number;
  count: number;
  action: AutomationActionDef;
  error: string | undefined;
  options: AutomationOptions | undefined;
  draft: Draft;
  warning: ReactNode;
  onChange: (a: AutomationActionDef) => void;
  onRemove: () => void;
  onMove: (dir: -1 | 1) => void;
}) {
  const Icon = ACTION_ICONS[action.kind];
  return (
    <li className="overflow-hidden rounded-lg border border-line-strong">
      <div className="flex items-center gap-2 border-b border-line bg-panel px-3 py-2">
        <span className="grid size-5 place-items-center rounded-xs bg-raised font-mono text-xs font-semibold text-muted">{index + 1}</span>
        <Icon className="size-4 text-muted" aria-hidden />
        <span className="flex-1 text-sm font-medium">{ACTION_LABEL[action.kind]}</span>
        <Button variant="ghost" size="icon-sm" aria-label={tr('moveUp')} disabled={index === 0} onClick={() => onMove(-1)}>
          <ArrowUp className="size-4" />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label={tr('moveDown')} disabled={index === count - 1} onClick={() => onMove(1)}>
          <ArrowDown className="size-4" />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label={tr('removeAction')} onClick={onRemove}>
          <Trash2 className="size-4" />
        </Button>
      </div>
      <div className="space-y-3 p-3">
        <ActionFields action={action} onChange={onChange} options={options} draft={draft} />
        {error && <FieldErrorText text={error} />}
        {warning}
      </div>
    </li>
  );
}

function ActionFields({ action, onChange, options, draft }: { action: AutomationActionDef; onChange: (a: AutomationActionDef) => void; options: AutomationOptions | undefined; draft: Draft }) {
  const { projects } = useSession();
  const agents = options?.agents?.map((a) => ({ id: a.id, label: `${a.name}${a.role ? ` (${a.role})` : ''}` })) ?? (options ? null : []);
  const workflows = options?.workflows?.map((w) => ({ id: w.id, label: w.name })) ?? (options ? null : []);
  const channels = options?.channels?.map((c) => ({ id: c.id, label: `#${c.name}` })) ?? (options ? null : []);

  switch (action.kind) {
    case 'run_agent':
      return (
        <>
          <Field label="Agent">
            {(p) => (
              <EntityPicker
                {...p}
                value={action.agentId}
                onChange={(agentId) => onChange(withAgent(action, agentId))}
                items={agents}
                placeholder={tr('pickAnAgent')}
                emptyLabel={action.agentSlug ? tr('bySlug', { slug: action.agentSlug }) : tr('pickAnAgent')}
              />
            )}
          </Field>
          <Field label={tr('instruction')} help={tr('theAgentAlsoGetsThe')}>
            {(p) => (
              <Textarea
                {...p}
                value={action.instruction}
                onChange={(e) => onChange({ ...action, instruction: e.target.value })}
                rows={4}
                placeholder={tr('eGReviewPrAnd', { example: '{{pr.number}}' })}
              />
            )}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={tr('postTheReplyInA')} help={tr('optional')}>
              {(p) => <ReplyTargetPicker {...p} action={action} onChange={onChange} channels={channels} />}
            </Field>
            <label className="flex items-center gap-3 self-end pb-2 text-sm">
              <Switch checked={action.wait !== false} onChange={(wait) => onChange({ ...action, wait })} label={tr('waitForTheResult')} />
              {tr('waitForTheAgentS')}
            </label>
          </div>
        </>
      );
    case 'run_workflow':
      return (
        <>
          <Field label="Workflow" help={action.workflowSlug && !action.workflowId ? tr('bySlug', { slug: action.workflowSlug }) : tr('theTaskCreatedByAn')}>
            {(p) => <EntityPicker {...p} value={action.workflowId} onChange={(workflowId) => onChange({ ...action, workflowId })} items={workflows} placeholder={tr('pickAWorkflow')} />}
          </Field>
          <Field label={tr('taskOptional')} help={tr('byDefaultTheTaskFrom')}>
            {(p) => <Input {...p} value={action.taskId ?? ''} onChange={(e) => onChange({ ...action, taskId: e.target.value })} placeholder="{{task.id}}" className="font-mono text-xs" />}
          </Field>
        </>
      );
    case 'create_task':
      return (
        <>
          <Field label={tr('title')}>
            {(p) => <Input {...p} value={action.title} onChange={(e) => onChange({ ...action, title: e.target.value })} placeholder={tr('eGRootCauseCheck', { example: '{{issue.title}}' })} />}
          </Field>
          <Field label={tr('descriptionMarkdown')}>{(p) => <Textarea {...p} value={action.description ?? ''} onChange={(e) => onChange({ ...action, description: e.target.value })} rows={3} />}</Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={tr('project')}>
              {(p) => (
                <Select {...p} value={action.projectId} onChange={(e) => onChange({ ...action, projectId: e.target.value })}>
                  <option value="">{draft.projectId ? tr('theAutomationSProject') : tr('fromTheTriggerMappedProject')}</option>
                  {projects.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.name}
                    </option>
                  ))}
                  {action.projectId && !projects.some((pr) => pr.id === action.projectId) && <option value={action.projectId}>{action.projectId}</option>}
                </Select>
              )}
            </Field>
            <Field label={tr('priority')}>
              {(p) => (
                <Select {...p} value={action.priority ?? 'none'} onChange={(e) => onChange({ ...action, priority: e.target.value as NonNullable<typeof action.priority> })}>
                  {Object.entries(PRIORITY_LABEL).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={tr('labels')} help={tr('commaSeparated')}>
              {(p) => <LabelsInput {...p} value={action.labels ?? []} onChange={(labels) => onChange({ ...action, labels })} />}
            </Field>
          </div>
          <Field label={tr('runAWorkflowForThe')} help={tr('optionalInsteadOfASeparate')}>
            {(p) => (
              <EntityPicker {...p} value={action.startWorkflowId ?? ''} onChange={(startWorkflowId) => onChange({ ...action, startWorkflowId })} items={workflows} placeholder={tr('noWorkflow')} />
            )}
          </Field>
        </>
      );
    case 'post_message':
      return (
        <>
          <Field label={tr('channel')}>
            {(p) => <EntityPicker {...p} value={action.channelId} onChange={(channelId) => onChange({ ...action, channelId })} items={channels} placeholder={tr('pickAChannel')} />}
          </Field>
          <Field label={tr('contentMarkdown')}>
            {(p) => <Textarea {...p} value={action.body} onChange={(e) => onChange({ ...action, body: e.target.value })} rows={3} placeholder={tr('eGNewTask', { example: '{{task.title}}' })} />}
          </Field>
        </>
      );
  }
}
