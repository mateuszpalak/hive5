import { CHANNEL_TEMPLATE_TYPES } from '@hive/contracts';
import { Field, Input, Select, Textarea } from '@/ui';
import { TEMPLATE_TYPE_LABEL } from './lib';
import type { EditorErrors, TemplateFields } from './OrgItemEditor';
import { marketplaceMessages } from './messages';

const { t: tr } = marketplaceMessages;

export function TemplateFieldsForm({ tpl, errors, onChange }: { tpl: TemplateFields; errors: EditorErrors; onChange: (tpl: TemplateFields) => void }) {
  const set = <K extends keyof TemplateFields>(key: K, value: TemplateFields[K]) => onChange({ ...tpl, [key]: value });
  return (
    <div className="space-y-4 rounded-xl border border-line p-3">
      <p className="text-sm font-medium">{tr('channelFromATemplate')}</p>
      <div className="grid grid-cols-2 gap-3">
        <Field label={tr('type')}>
          {(p) => (
            <Select {...p} value={tpl.type} onChange={(e) => set('type', e.target.value as TemplateFields['type'])}>
              {CHANNEL_TEMPLATE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {TEMPLATE_TYPE_LABEL[t]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={tr('visibility')}>
          {(p) => (
            <Select {...p} value={tpl.visibility} onChange={(e) => set('visibility', e.target.value as TemplateFields['visibility'])}>
              <option value="public">{tr('public')}</option>
              <option value="private">{tr('private')}</option>
            </Select>
          )}
        </Field>
      </div>
      <Field label={tr('channelNamePattern')} help={tr('namePatternHelp', { variables: '{{name}}, {{date}}, {{owner}}, {{project}}' })} error={errors['tpl.namePattern']}>
        {(p) => <Input {...p} className="font-mono" value={tpl.namePattern} onChange={(e) => set('namePattern', e.target.value)} placeholder="retro-{{date}}" />}
      </Field>
      <Field label={tr('channelTopic')}>{(p) => <Input {...p} value={tpl.topic} onChange={(e) => set('topic', e.target.value)} placeholder={tr('topicPlaceholder', { name: '{{name}}' })} />}</Field>
      <Field label={tr('formFields')} help={tr('onePerLineKeyLabel')} error={errors['tpl.variables']}>
        {(p) => <Textarea {...p} rows={3} className="font-mono text-xs" value={tpl.variables} onChange={(e) => set('variables', e.target.value)} placeholder={tr('variablesPlaceholder')} />}
      </Field>
      <Field label={tr('startingDocumentTitle')}>{(p) => <Input {...p} value={tpl.canvasTitle} onChange={(e) => set('canvasTitle', e.target.value)} />}</Field>
      <Field label={tr('agentsInTheChannel')} help={tr('agentSlugsCommaSeparated')}>
        {(p) => <Input {...p} className="font-mono" value={tpl.agents} onChange={(e) => set('agents', e.target.value)} placeholder="tech-planner" />}
      </Field>
      <Field label={tr('pinnedWorkflows')} help={tr('slugsCommaSeparated')}>
        {(p) => <Input {...p} className="font-mono" value={tpl.workflows} onChange={(e) => set('workflows', e.target.value)} />}
      </Field>
      <Field label={tr('pinnedAutomations')} help={tr('slugsCommaSeparated')}>
        {(p) => <Input {...p} className="font-mono" value={tpl.automations} onChange={(e) => set('automations', e.target.value)} />}
      </Field>
      <Field label={tr('lifetimeDaysWithoutActivity')} help={tr('emptyAPermanentChannel')} error={errors['tpl.ttlDays']}>
        {(p) => <Input {...p} inputMode="numeric" value={tpl.ttlDays} onChange={(e) => set('ttlDays', e.target.value)} placeholder="7" />}
      </Field>
    </div>
  );
}
