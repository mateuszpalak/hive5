import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ShieldCheck, Trash2 } from 'lucide-react';
import { isRepoScopedRuleKind, type AgentApproval, type AgentPermissionRule, type Id, type PermissionRuleOptions, type PermissionRuleScope } from '@hive/contracts';
import { api, compareText, useServerCapability, useSession } from '@/shell';
import { Badge, Button, Card, CardHeader, cn, ListEmpty, ListGroup, ListSection, Select, Spinner, toast } from '@/ui';
import { agentKeys } from './api';
import { relativeTime } from './format';
import { rulesMessages } from './rules.messages';

const { t } = rulesMessages;

/**
 * PLQ-428 "Always allow…": approve a tool call and keep a permission rule for later calls of
 * the same narrow shape, plus the "Permission rules" lists (agent page, Settings). The server proposes
 * the rules (narrowest first) and checks the choice again; high-risk calls get no proposals.
 */

export const ruleKeys = {
  options: (approvalId: Id) => ['agents', 'rule-options', approvalId] as const,
  list: (orgId: Id, agentId?: Id) => ['agents', 'permission-rules', orgId, agentId ?? 'all'] as const,
  all: ['agents', 'permission-rules'] as const,
};

export function useRuleOptions(approvalId: Id, enabled: boolean) {
  return useQuery({
    queryKey: ruleKeys.options(approvalId),
    enabled,
    staleTime: 10_000,
    queryFn: async () => (await api.get<{ options: PermissionRuleOptions }>(`/api/agents/approvals/${approvalId}/rule-options`)).options,
  });
}

export function useApproveWithRule() {
  const qc = useQueryClient();
  const { org } = useSession();
  return useMutation({
    mutationFn: (input: { id: Id; rule: { key: string; scope: PermissionRuleScope; forEveryone?: boolean } }) =>
      api.post<{ approval: AgentApproval; rule?: AgentPermissionRule }>(`/api/agents/approvals/${input.id}`, { decision: 'approve', rule: input.rule }),
    onSuccess: ({ approval }) => {
      void qc.invalidateQueries({ queryKey: agentKeys.approvals(org.id) });
      void qc.invalidateQueries({ queryKey: agentKeys.run(approval.runId) });
      void qc.invalidateQueries({ queryKey: agentKeys.chatApprovalsAll });
      void qc.invalidateQueries({ queryKey: ruleKeys.all });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
}

export function usePermissionRules(agentId?: Id) {
  const { org } = useSession();
  const supported = useServerCapability('permission-rules') !== false;
  return useQuery({
    queryKey: ruleKeys.list(org.id, agentId),
    enabled: supported,
    queryFn: async () => (await api.get<{ rules: AgentPermissionRule[] }>('/api/agents/permission-rules', agentId ? { query: { agentId } } : undefined)).rules,
  });
}

export function useRevokeRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: Id) => api.delete<{ rule: AgentPermissionRule }>(`/api/agents/permission-rules/${id}`),
    onSuccess: () => {
      toast.success(t('perm.removed'), { description: t('perm.removedHint') });
      void qc.invalidateQueries({ queryKey: ruleKeys.all });
    },
    onError: (err) => toast.error(t('perm.removeFailed'), { description: (err as Error).message }),
  });
}

/** Whether the card offers "Always allow…" at all (tool calls below high risk, on servers that know rules). */
export function useCanAlwaysAllow(approval: Pick<AgentApproval, 'kind' | 'tool'>, highRisk: boolean): boolean {
  const supported = useServerCapability('permission-rules') !== false;
  return supported && approval.kind === 'tool' && Boolean(approval.tool) && !highRisk;
}

const scopeLabel = (s: PermissionRuleScope) => ({ title: t(`perm.scope.${s}`), hint: t(`perm.scope.${s}Hint`) });

/**
 * The "Always allow…" step of an approval card: pick exactly what is allowed from the
 * server's proposals (narrowest first, preselected) and for whom, then approve and save the rule.
 */
export function AlwaysAllowPanel({ approval, onCancel, onDone }: { approval: AgentApproval; onCancel: () => void; onDone?: () => void }) {
  const options = useRuleOptions(approval.id, true);
  const approve = useApproveWithRule();
  const [key, setKey] = useState<string | null>(null);
  const [scope, setScope] = useState<PermissionRuleScope>('agent');
  const [forEveryone, setForEveryone] = useState(false);
  const groupId = useId();

  if (options.isLoading) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted">
        <Spinner className="size-4" /> {t('perm.checking')}
      </p>
    );
  }
  const data = options.data;
  if (options.error || !data || !data.eligible) {
    return (
      <div className="space-y-2">
        <p className="text-sm text-muted">
          {data && !data.eligible ? data.reason : t('perm.checkFailed')} {t('perm.onceOnly')}
        </p>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t('back')}
        </Button>
      </div>
    );
  }
  const chosen = data.proposals.find((p) => p.key === key) ?? data.proposals[0]!;

  const submit = () =>
    approve.mutate(
      { id: approval.id, rule: { key: chosen.key, scope, ...(forEveryone ? { forEveryone: true } : {}) } },
      {
        onSuccess: ({ rule }) => {
          toast.success(t('perm.saved'), { description: rule ? t('perm.savedHint', { rule: rule.label ?? rule.pattern }) : undefined });
          onDone?.();
        },
        onError: (err) => toast.error(t('perm.saveFailed'), { description: (err as Error).message }),
      },
    );

  return (
    <form
      className="space-y-3"
      aria-label={t('perm.alwaysAllow')}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel();
      }}
    >
      <fieldset className="space-y-1.5">
        <legend className="mb-1 text-sm font-medium">{t('perm.alwaysAllow')}</legend>
        {data.proposals.map((p, i) => (
          <label
            key={p.key}
            className={cn('flex cursor-pointer items-start gap-2.5 rounded-lg border border-border px-3 py-2 text-sm', chosen.key === p.key ? 'bg-surface-2' : 'hover:bg-surface-2/60')}
          >
            <input type="radio" name={`${groupId}-rule`} className="mt-0.5 size-4 shrink-0 accent-accent" checked={chosen.key === p.key} onChange={() => setKey(p.key)} />
            <span className="min-w-0">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-mono text-[13px] [overflow-wrap:anywhere] text-fg">{p.label}</span>
                <span className="text-xs text-muted">{i === 0 ? t('perm.narrowest') : t('perm.wider')}</span>
              </span>
              <span className="block text-xs text-muted">{p.allows}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {isRepoScopedRuleKind(chosen.kind) && data.repo !== undefined && <p className="text-xs text-muted">{data.repo ? t('perm.repoOnly', { repo: data.repo.name }) : t('perm.noRepo')}</p>}
      <fieldset className="space-y-1.5">
        <legend className="mb-1 text-sm font-medium">{t('perm.forWhom')}</legend>
        {(['agent', 'project'] as const).map((s) => {
          const available = data.scopes.includes(s);
          return (
            <label key={s} className={cn('flex items-start gap-2.5 text-sm', available ? 'cursor-pointer' : 'text-subtle')}>
              <input type="radio" name={`${groupId}-scope`} className="mt-0.5 size-4 shrink-0 accent-accent" checked={scope === s} disabled={!available} onChange={() => setScope(s)} />
              <span>
                {scopeLabel(s).title}
                <span className="block text-xs text-muted">{available ? scopeLabel(s).hint : t('perm.noProject')}</span>
              </span>
            </label>
          );
        })}
        {data.canApplyToEveryone && (
          <label className="flex cursor-pointer items-start gap-2.5 pt-1 text-sm">
            <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-accent" checked={forEveryone} onChange={(e) => setForEveryone(e.target.checked)} />
            <span>
              {t('perm.everyone')}
              <span className="block text-xs text-muted">{t('perm.everyoneHint')}</span>
            </span>
          </label>
        )}
      </fieldset>
      <p className="text-xs text-muted">{t('perm.stillAsk')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" variant="primary" icon={<Check className="size-4" />} loading={approve.isPending}>
          {t('perm.approveRemember')}
        </Button>
        <Button size="sm" variant="ghost" disabled={approve.isPending} onClick={onCancel}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}

/**
 * PLQ-458 (D36): where a file rule applies. Null for other kinds and for servers before PLQ-458
 * (no `repoId` on the rule).
 */
export function repoScopeText(rule: Pick<AgentPermissionRule, 'kind' | 'repoId' | 'repoName' | 'projectId'>): string | null {
  if (!isRepoScopedRuleKind(rule.kind) || rule.repoId === undefined || !rule.projectId) return null;
  if (rule.repoId === null) return t('perm.noRepoBadge');
  return t('perm.repoBadge', { name: rule.repoName ?? t('unknown') });
}

function scopeText(rule: AgentPermissionRule): string {
  const where = rule.projectName ? t('perm.inProject', { name: rule.projectName }) : rule.projectId ? t('perm.inSomeProject') : t('perm.outsideProjects');
  return rule.agentId ? `${rule.agentName ?? t('perm.thisAgent')} · ${where}` : t('perm.allAgents', { where });
}

/** One rule: what it allows, for whom, who created it and when, how often it was used; revoke. */
export function PermissionRuleRow({ rule, showAgent }: { rule: AgentPermissionRule; showAgent: boolean }) {
  const revoke = useRevokeRule();
  const repoText = repoScopeText(rule);
  const used = rule.useCount === 0 ? t('perm.unused') : `${t('perm.used', { count: rule.useCount })}${rule.lastUsedAt ? t('perm.lastUsed', { when: relativeTime(rule.lastUsedAt) }) : ''}`;
  return (
    <li className="flex min-w-0 items-start gap-3 py-2.5">
      <ShieldCheck className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-mono text-[13px] [overflow-wrap:anywhere] text-fg">{rule.label ?? rule.pattern}</p>
        <div className="flex flex-wrap gap-1">
          <Badge tone="neutral">{t(`kind.${rule.kind}`)}</Badge>
          {(showAgent || !rule.agentId) && <Badge tone="neutral">{scopeText(rule)}</Badge>}
          {repoText && <Badge tone="neutral">{repoText}</Badge>}
          <Badge tone="neutral">{rule.appliesToUserId ? t('perm.forOne', { name: rule.appliesToName ?? t('perm.onePerson') }) : t('perm.forEveryone')}</Badge>
        </div>
        <p className="text-xs text-muted">
          {rule.createdByName ? `${rule.createdByName}, ` : ''}
          {relativeTime(rule.createdAt)} · {used}
        </p>
      </div>
      <Button
        variant="ghost"
        icon={<Trash2 className="size-4" />}
        loading={revoke.isPending}
        aria-label={t('perm.removeRule', { rule: rule.label ?? rule.pattern })}
        onClick={() => revoke.mutate(rule.id)}
        className="shrink-0"
      >
        {t('delete')}
      </Button>
    </li>
  );
}

/** the rules: plain rows inside the agent page's card, a grouped list (D69) in Settings (`grouped`) */
function RulesBody({ query, showAgent, empty, grouped = false }: { query: ReturnType<typeof usePermissionRules>; showAgent: boolean; empty: string; grouped?: boolean }) {
  if (query.isLoading) return <Spinner />;
  const message = (text: string) => (grouped ? <ListEmpty>{text}</ListEmpty> : <p className="text-sm text-muted">{text}</p>);
  if (query.error) return message(t('perm.loadFailed'));
  const rules = query.data ?? [];
  if (!rules.length) return message(empty);
  const rows = rules.map((r) => <PermissionRuleRow key={r.id} rule={r} showAgent={showAgent} />);
  return grouped ? (
    <ListGroup aria-label={t('perm.title')} className="[&>li]:min-h-12 [&>li]:px-4">
      {rows}
    </ListGroup>
  ) : (
    <ul className="divide-y divide-border" aria-label={t('perm.title')}>
      {rows}
    </ul>
  );
}

/** "Permission rules" on the agent page: this agent's rules and the project-wide ones that cover it. */
export function AgentPermissionRulesCard({ agentId }: { agentId: Id }) {
  const supported = useServerCapability('permission-rules') !== false;
  const query = usePermissionRules(agentId);
  if (!supported) return null;
  return (
    <Card>
      <CardHeader title={t('perm.title')} description={t('perm.agentHelp')} />
      <div className="px-4 pb-2">
        <RulesBody query={query} showAgent={false} empty={t('perm.agentEmpty')} />
      </div>
    </Card>
  );
}

/** a value of the repository filter: every rule, one repository's file rules, file rules without a repository */
type RepoFilter = 'all' | 'none' | `repo:${string}`;

/** PLQ-458: the repositories the listed file rules belong to (for the Settings filter), sorted by project and name */
export function ruleRepoOptions(rules: readonly AgentPermissionRule[]): { value: RepoFilter; label: string }[] {
  const repos = new Map<string, string>();
  let none = false;
  for (const r of rules) {
    if (!isRepoScopedRuleKind(r.kind) || r.repoId === undefined || !r.projectId) continue;
    if (r.repoId === null) none = true;
    else repos.set(r.repoId, `${r.projectName ? `${r.projectName} / ` : ''}${r.repoName ?? t('unknown')}`);
  }
  const out: { value: RepoFilter; label: string }[] = [...repos].sort((a, b) => compareText(a[1], b[1])).map(([id, label]) => ({ value: `repo:${id}`, label }));
  if (none) out.push({ value: 'none', label: t('perm.filesNoRepo') });
  return out;
}

/** PLQ-458: rules shown for a repository filter (a repository: its file rules only) */
export function filterRulesByRepo(rules: readonly AgentPermissionRule[], filter: RepoFilter): AgentPermissionRule[] {
  if (filter === 'all') return [...rules];
  return rules.filter((r) => isRepoScopedRuleKind(r.kind) && r.repoId !== undefined && (filter === 'none' ? r.repoId === null : `repo:${r.repoId ?? ''}` === filter));
}

/** Settings › Permission rules: every rule I may see (admins: all of the organisation), a flat section (D69). */
export function PermissionRulesPanel() {
  const supported = useServerCapability('permission-rules') !== false;
  const { hasRole } = useSession();
  const query = usePermissionRules();
  const [repoFilter, setRepoFilter] = useState<RepoFilter>('all');
  const repoOptions = ruleRepoOptions(query.data ?? []);
  const activeFilter: RepoFilter = repoFilter === 'all' || repoOptions.some((o) => o.value === repoFilter) ? repoFilter : 'all';
  const shown = { ...query, data: query.data ? filterRulesByRepo(query.data, activeFilter) : query.data } as ReturnType<typeof usePermissionRules>;
  if (!supported)
    return (
      <ListSection title={t('perm.title')}>
        <ListEmpty>{t('perm.unsupported')}</ListEmpty>
      </ListSection>
    );
  return (
    <ListSection title={t('perm.title')} description={hasRole('admin') ? t('perm.adminHelp') : t('perm.memberHelp')}>
      {repoOptions.length > 0 && (
        <div>
          <label className="flex max-w-sm flex-col gap-1 text-sm">
            <span className="text-muted">{t('perm.repository')}</span>
            <Select value={activeFilter} onChange={(e) => setRepoFilter(e.target.value as RepoFilter)} aria-label={t('perm.filter')}>
              <option value="all">{t('perm.allRules')}</option>
              {repoOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </label>
          <p className="mt-1 text-xs text-muted">{t('perm.filterHelp')}</p>
        </div>
      )}
      <RulesBody query={shown} showAgent grouped empty={activeFilter === 'all' ? t('perm.empty') : t('perm.emptyRepo')} />
    </ListSection>
  );
}
