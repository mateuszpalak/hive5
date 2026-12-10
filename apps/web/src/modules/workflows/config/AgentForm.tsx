import { Field, Input, Select } from '@/ui';
import { workflowsMessages } from '../messages';
import type { Catalog } from '../types';
import { ArtifactFields, num, Section, str, TemplateArea, type FormProps } from './form-parts';
import { StepModelFields, StepReviewerFields } from './StepModelFields';

const { t: tr } = workflowsMessages;

export function agentChoiceValue(config: Record<string, unknown>, catalog: Catalog | undefined): string {
  const remote = str(config['remoteAgent']) || str(config['remoteAgentId']);
  if (remote) {
    const r = (catalog?.remoteAgents ?? []).find((x) => x.slug === remote || x.id === remote);
    return `a2a:${r?.slug ?? remote}`;
  }
  const current = str(config['agentId']) || str(config['agentSlug']);
  return (catalog?.agents ?? []).find((a) => a.id === current || a.slug === current)?.slug ?? '';
}

export function AgentForm({ config, set, catalog, nodeIds }: FormProps) {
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
      <Section title={tr('config.agent')}>
        <Field label={tr('config.agent')} help={agents.length === 0 && remoteAgents.length === 0 ? tr('noAgentsInTheOrganization') : remote ? tr('remoteA2aAgentItGets') : undefined}>
          {(p) =>
            agents.length || remoteAgents.length ? (
              <Select {...p} value={known ? agentChoiceValue(config, catalog) : ''} onChange={(e) => choose(e.target.value)}>
                <option value="">{tr('pickAnAgent')}</option>
                {agents.length > 0 && (
                  <optgroup label={tr('hive5Agents')}>
                    {agents.map((a) => (
                      <option key={a.id} value={a.slug}>
                        {a.name}
                        {a.role ? ` · ${a.role}` : ''}
                      </option>
                    ))}
                  </optgroup>
                )}
                {remoteAgents.length > 0 && (
                  <optgroup label={tr('remoteAgentsA2a')}>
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
          <p className="text-xs text-warning">{remote ? tr('theRemoteAgentIsNot', { current }) : tr('theAgentIsNotInstalled', { current })}</p>
        )}
        <TemplateArea
          label={tr('instruction')}
          value={str(config['instruction'])}
          onChange={(v) => set('instruction', v)}
          nodeIds={nodeIds}
          rows={7}
          placeholder={tr('prepareATechnicalPlanFor', { variable: '{{task.title}}' })}
        />
      </Section>
      <Section title={tr('result2')}>
        <ArtifactFields config={config} set={set} />
      </Section>
      <Section title={tr('advanced')}>
        {!remote && <StepModelFields config={config} set={set} agent={agents.find((a) => a.id === current || a.slug === current)} />}
        {!remote && <StepReviewerFields config={config} set={set} nodeIds={nodeIds} />}
        <div className="grid grid-cols-2 gap-2">
          <Field label={tr('retries')}>
            {(p) => <Input {...p} type="number" min={0} max={5} value={num(config['retries'])} onChange={(e) => set('retries', e.target.value === '' ? undefined : Number(e.target.value))} />}
          </Field>
          <Field label={tr('limitMin')}>
            {(p) => <Input {...p} type="number" min={0} value={num(config['timeoutMinutes'])} onChange={(e) => set('timeoutMinutes', e.target.value === '' ? undefined : Number(e.target.value))} />}
          </Field>
        </div>
      </Section>
    </>
  );
}
