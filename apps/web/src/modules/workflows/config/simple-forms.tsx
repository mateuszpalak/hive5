import type { JsonObject } from '@hive/contracts';
import { Field, Input, Select, Textarea } from '@/ui';
import { workflowsMessages } from '../messages';
import { Section, str, TemplateArea, type FormProps } from './form-parts';

const { t: tr, rich } = workflowsMessages;

export function ConditionForm({ config, set }: FormProps) {
  return (
    <Section title={tr('expression')}>
      <Field label={tr('condition')} help="Np. task.priority in ['high', 'urgent'] && len(steps.review.result) > 0">
        {(p) => <Textarea {...p} rows={3} className="font-mono text-[13px]" value={str(config['expression'])} onChange={(e) => set('expression', e.target.value)} />}
      </Field>
      <div className="rounded-xl bg-fill p-3 text-xs leading-relaxed text-muted">
        {rich('operatorsHelp', {
          operators: <code>== != &lt; &gt; &amp;&amp; || not in contains startsWith matches</code>,
          functions: <code>len lower upper exists empty</code>,
          yes: <b>{tr('yes')}</b>,
          no: <b>{tr('no')}</b>,
        })}
      </div>
    </Section>
  );
}

export function HumanTaskForm({ config, set, catalog, nodeIds }: FormProps) {
  const assignee = config['assignee'];
  const value =
    assignee === 'starter' ? 'starter' : assignee && typeof assignee === 'object' && !Array.isArray(assignee) ? str((assignee as JsonObject)['id']) : typeof assignee === 'string' ? assignee : '';
  return (
    <Section title={tr('task')}>
      <Field label={tr('taskTitle')}>
        {(p) => <Input {...p} value={str(config['title'])} placeholder={tr('ship', { variable: '{{task.title}}' })} onChange={(e) => set('title', e.target.value)} />}
      </Field>
      <TemplateArea label={tr('instruction')} value={str(config['instruction'])} onChange={(v) => set('instruction', v)} nodeIds={nodeIds} rows={4} />
      <Field label={tr('assignTo')}>
        {(p) => (
          <Select {...p} value={value} onChange={(e) => set('assignee', e.target.value === '' ? undefined : e.target.value === 'starter' ? 'starter' : { kind: 'user', id: e.target.value })}>
            <option value="">{tr('nobody')}</option>
            <option value="starter">{tr('thePersonWhoStartsThe2')}</option>
            {(catalog?.members ?? []).map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <p className="text-xs text-muted">{tr('theStepWaitsUntilThe')}</p>
    </Section>
  );
}

export function DecisionForm({ config, set, catalog, nodeIds }: FormProps) {
  const agents = catalog?.agents ?? [];
  const current = str(config['agentId']) || str(config['agentSlug']);
  const known = agents.find((a) => a.id === current || a.slug === current);
  return (
    <>
      <Section title={tr('decision.section')}>
        <TemplateArea label={tr('decision.question')} value={str(config['question'])} onChange={(v) => set('question', v || undefined)} nodeIds={nodeIds} rows={2} />
        <Field label={tr('decision.agent')} help={tr('decision.agentHelp')}>
          {(p) => (
            <Select
              {...p}
              value={known?.slug ?? ''}
              onChange={(e) => {
                set('agentSlug', e.target.value || undefined);
                set('agentId', undefined);
              }}
            >
              <option value="">{tr('decision.prevAgent')}</option>
              {agents.map((a) => (
                <option key={a.id} value={a.slug}>
                  {a.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <TemplateArea label={tr('decision.context')} value={str(config['context'])} onChange={(v) => set('context', v || undefined)} nodeIds={nodeIds} rows={3} />
      </Section>
      <Section title={tr('decision.options')}>
        <p className="text-xs leading-relaxed text-muted">{tr('decision.optionsHelp')}</p>
        <p className="text-xs leading-relaxed text-muted">{tr('decision.notAGate')}</p>
      </Section>
    </>
  );
}

export function EndForm({ config, set }: FormProps) {
  return (
    <Section title={tr('end')}>
      <Field label={tr('runResult')}>
        {(p) => (
          <Select {...p} value={config['outcome'] === 'failed' ? 'failed' : 'succeeded'} onChange={(e) => set('outcome', e.target.value === 'failed' ? 'failed' : undefined)}>
            <option value="succeeded">{tr('success')}</option>
            <option value="failed">{tr('error')}</option>
          </Select>
        )}
      </Field>
      <Field label={tr('message')}>{(p) => <Input {...p} value={str(config['message'])} onChange={(e) => set('message', e.target.value || undefined)} />}</Field>
    </Section>
  );
}
