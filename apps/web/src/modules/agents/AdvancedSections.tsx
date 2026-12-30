import { DEFAULT_AGENT_GUARDS, DEFAULT_AGENT_INVOCATION_POLICY, errorMessage, type AgentGuardSettings, type AgentInvocationPolicy, type ReviewerSpec } from '@hive/contracts';
import { ApiError, useSession } from '@/shell';
import { AdvancedFold, AdvancedPart, type AdvancedSection } from './FormSections';
import { InvocationPolicyField } from './form-fields';
import { INVOCATION_MODE_LABEL } from './format';
import { GuardsField } from './GuardsField';
import { NetworkAccessField, useNetworkSettingNote } from './network';
import { ReviewModelField } from './ReviewModelField';
import type { AgentDetails, AgentFormValues, ProviderInfo } from './types';
import { KnowledgeScopeField } from './WhereFields';
import { formMessages } from './form.messages';

const { t: tr } = formMessages;

export interface AdvancedError {
  section: AdvancedSection;
  message: string;
}

const SECTION_OF_FIELD: Readonly<Record<string, AdvancedSection>> = {
  network: 'network',
  knowledgeScope: 'knowledge',
  reviewModels: 'review',
  invocationPolicy: 'guards',
  guards: 'guards',
};

interface FieldIssue {
  path?: (string | number)[];
  message?: string;
}

export function advancedErrorOf(err: unknown): AdvancedError | null {
  if (!(err instanceof ApiError)) return null;
  if (err.rawCode === 'agent_network_not_permitted') return { section: 'network', message: errorMessage(err) };
  const issues = Array.isArray(err.details) ? (err.details as FieldIssue[]) : [];
  const [issue] = issues;
  const section = SECTION_OF_FIELD[String(issue?.path?.[0])];
  return section ? { section, message: issue?.message ?? errorMessage(err) } : null;
}

function invocationNote(policy: AgentInvocationPolicy): string[] {
  if (policy.mode === DEFAULT_AGENT_INVOCATION_POLICY.mode) return [];
  const who = INVOCATION_MODE_LABEL[policy.mode];
  return [`${tr('invocation.legend')}: ${policy.mode === 'allowlist' ? `${who} (${policy.allowlist.length})` : who}`];
}

function guardNotes({ todoContinuation, replyGuard, reinjectAfterCompact }: AgentGuardSettings): string[] {
  const off = (label: string) => `${label}: ${tr('advanced.off')}`;
  const todo = !todoContinuation.enabled
    ? [off(tr('guards.todo'))]
    : todoContinuation.maxPerPrompt !== DEFAULT_AGENT_GUARDS.todoContinuation.maxPerPrompt
      ? [`${tr('guards.todo')}: ${tr('guards.max', { n: todoContinuation.maxPerPrompt })}`]
      : [];
  return [...todo, ...(replyGuard ? [] : [off(tr('guards.reply'))]), ...(reinjectAfterCompact ? [] : [off(tr('guards.reinject'))])];
}

function reviewerName(spec: ReviewerSpec, providers: ProviderInfo[]): string {
  if (spec.kind === 'different_from_author') return tr('review.auto');
  const provider = providers.find((p) => p.id === spec.provider);
  return provider?.models.find((m) => m.id === spec.model)?.label ?? [provider?.name ?? spec.provider, spec.model].filter(Boolean).join(' ');
}

function useChangedValues(value: AgentFormValues, providers: ProviderInfo[]): string[] {
  const { projects } = useSession();
  const network = useNetworkSettingNote(value.network);
  const scope = value.knowledgeScope;
  const projectName = scope.kind === 'project' ? (projects.find((p) => p.id === scope.projectId)?.name ?? tr('advanced.unknownProject')) : null;
  return [
    ...(network ? [network] : []),
    ...(projectName ? [`${tr('where.scope')}: ${projectName}`] : []),
    ...(value.reviewModels?.length ? [`${tr('section.review')}: ${value.reviewModels.map((r) => reviewerName(r, providers)).join(', ')}`] : []),
    ...invocationNote(value.invocationPolicy),
    ...guardNotes(value.guards),
  ];
}

export function AdvancedSections({
  value,
  onChange,
  agent,
  providers,
  error,
}: {
  value: AgentFormValues;
  onChange: (patch: Partial<AgentFormValues>) => void;
  agent: AgentDetails | null | undefined;
  providers: ProviderInfo[];
  error: AdvancedError | null;
}) {
  const { user } = useSession();
  const changed = useChangedValues(value, providers);
  const errorIn = (section: AdvancedSection) => (error?.section === section ? error.message : undefined);
  return (
    <AdvancedFold changed={changed} failed={error !== null}>
      <AdvancedPart section="network" error={errorIn('network')}>
        <NetworkAccessField value={value.network} onChange={(network) => onChange({ network })} provider={value.provider} saved={agent?.network} />
      </AdvancedPart>
      <AdvancedPart section="knowledge" error={errorIn('knowledge')}>
        <KnowledgeScopeField value={value.knowledgeScope} onChange={(knowledgeScope) => onChange({ knowledgeScope })} />
      </AdvancedPart>
      <AdvancedPart section="review" title={tr('section.review')} description={tr('section.reviewHelp')} error={errorIn('review')}>
        <ReviewModelField providers={providers} value={value.reviewModels} onChange={(reviewModels) => onChange({ reviewModels })} />
      </AdvancedPart>
      <AdvancedPart section="guards" title={tr('section.guards')} description={tr('section.guardsHelp')} error={errorIn('guards')}>
        <InvocationPolicyField value={value.invocationPolicy} onChange={(invocationPolicy) => onChange({ invocationPolicy })} ownerId={agent ? (agent.ownerId ?? agent.authorId) : user.id} />
        <GuardsField value={value.guards} onChange={(guards) => onChange({ guards })} />
      </AdvancedPart>
    </AdvancedFold>
  );
}
