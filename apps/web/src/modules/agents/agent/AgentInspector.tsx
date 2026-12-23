import { useState, type ReactNode } from 'react';
import { DEFAULT_AGENT_INVOCATION_POLICY } from '@hive/contracts';
import { Badge, Button, ListSection, Markdown } from '@/ui';
import { AgentMemoryCard } from '../AgentMemoryCard';
import { AgentSetupResume } from '../AgentSetup';
import { AutonomyCard } from '../autonomy';
import { INVOCATION_MODE_LABEL, PERMISSIONS } from '../format';
import { AgentFeedbackCard } from '../learning';
import { AgentPermissionRulesCard } from '../permission-rules';
import { profileMessages } from '../profile.messages';
import type { AgentDetails } from '../types';
import { AgentUsageCard } from '../UsagePanel';
import { InspectorFold } from './InspectorFold';

const { t: tr } = profileMessages;

function Fact({ term, children, hint }: { term: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="flex gap-2.5 py-1">
      <dt className="w-24 shrink-0 text-muted">{term}</dt>
      <dd className="min-w-0 flex-1">
        <div className="[overflow-wrap:anywhere] text-ink">{children}</div>
        {hint && <div className="text-small text-pretty text-muted">{hint}</div>}
      </dd>
    </div>
  );
}

const invocationMode = (agent: AgentDetails) => (agent.invocationPolicy ?? DEFAULT_AGENT_INVOCATION_POLICY).mode;

export function AboutSection({ agent }: { agent: AgentDetails }) {
  const permission = PERMISSIONS[agent.permissions];
  const callers = INVOCATION_MODE_LABEL[invocationMode(agent)];
  const callersLimited = invocationMode(agent) !== DEFAULT_AGENT_INVOCATION_POLICY.mode;
  return (
    <ListSection title={tr('details.title')}>
      {agent.description && <p className="text-sm text-pretty text-muted">{agent.description}</p>}
      <dl className="text-sm">
        <Fact term={tr('details.model')}>
          {agent.provider} · {agent.model}
        </Fact>
        <Fact term={tr('details.permissions')}>
          <span title={permission.description}>{permission.label}</span>
        </Fact>
        {callersLimited && <Fact term={tr('details.whoCalls')}>{callers}</Fact>}
        {agent.skills.length > 0 && <Fact term={tr('details.skills')}>{agent.skills.join(', ')}</Fact>}
        {agent.apps.length > 0 && <Fact term={tr('details.apps')}>{agent.apps.join(', ')}</Fact>}
      </dl>
      <AgentSetupResume agent={agent} />
    </ListSection>
  );
}

export function DetailsFold({ agent }: { agent: AgentDetails }) {
  const [showInstructions, setShowInstructions] = useState(false);
  const permission = PERMISSIONS[agent.permissions];
  return (
    <InspectorFold title={tr('details.more')}>
      <dl className="text-sm">
        {agent.persona && <Fact term={tr('details.persona')}>{agent.persona}</Fact>}
        {agent.traits.length > 0 && (
          <Fact term={tr('details.traits')}>
            <span className="flex flex-wrap gap-1">
              {agent.traits.map((trait) => (
                <Badge key={trait}>{trait}</Badge>
              ))}
            </span>
          </Fact>
        )}
        <Fact term={tr('details.permissions')} hint={permission.description}>
          {permission.label}
        </Fact>
        <Fact term={tr('details.where')} hint={tr('details.payerDeviceHelp')}>
          {tr('details.payerDevice')}
        </Fact>
        <Fact term={tr('details.whoCalls')} hint={tr('details.commands')}>
          {INVOCATION_MODE_LABEL[invocationMode(agent)]}
        </Fact>
      </dl>
      <p className="text-xs text-subtle">
        {agent.source === 'marketplace' ? tr('details.marketplace', { slug: agent.sourceSlug ?? '', version: agent.version }) : tr('details.own', { version: agent.version })}
      </p>
      {agent.instructions && (
        <Button size="sm" variant="secondary" aria-expanded={showInstructions} onClick={() => setShowInstructions((s) => !s)}>
          {showInstructions ? tr('details.hideInstructions') : tr('details.showInstructions')}
        </Button>
      )}
      {agent.instructions && showInstructions && (
        <div className="max-h-96 overflow-y-auto rounded-xl bg-fill p-4 text-sm scrollbar-thin">
          <Markdown>{agent.instructions}</Markdown>
        </div>
      )}
    </InspectorFold>
  );
}

export function AgentInspector({ agent, canManage }: { agent: AgentDetails; canManage: boolean }) {
  return (
    <div className="space-y-5">
      <AboutSection agent={agent} />
      <div className="divide-y divide-line border-t border-line">
        <DetailsFold agent={agent} />
        <AutonomyCard place={{ agentId: agent.id }} description={tr('autonomy.description')} />
        <AgentPermissionRulesCard agentId={agent.id} />
        <AgentMemoryCard agentId={agent.id} />
        <AgentUsageCard agent={agent} />
        <AgentFeedbackCard agent={agent} canManage={canManage} />
      </div>
    </div>
  );
}
