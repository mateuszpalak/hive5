import { agentsResponseSchema, handoffResponseSchema, teamLimitsResponseSchema } from '@hive/contracts';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Forward, Laptop, Sparkles } from 'lucide-react';
import type { CreateHandoffBody, Handoff, HandoffSourceKind, Id, TeamMemberLimits } from '@hive/contracts';
import { api } from '@/lib/api';
import { Avatar, Badge, Button, Dialog, Field, Input, Select, Spinner, Textarea, limitLevel, toast, type ButtonProps, type LimitLevel } from '@/ui';
import { useSession } from './session';
import { shellMessages } from './messages';

export const teamKeys = {
  limits: (orgId: string) => ['team', 'limits', orgId] as const,
  handoffs: (orgId: string, box: string) => ['team', 'handoffs', orgId, box] as const,
  settings: (orgId: string) => ['team', 'settings', orgId] as const,
};

export function useTeamLimits(enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: teamKeys.limits(org.id),
    enabled,
    queryFn: () => api.get('/api/team/limits', teamLimitsResponseSchema),
    staleTime: 30_000,
  });
}

export interface HandoffTarget {
  kind: HandoffSourceKind;
  id?: Id;
  nodeId?: string;
  channelId?: Id;
  threadId?: Id | null;
  /** PLQ-407: tab of a DM (null / absent = the main tab) */
  conversationId?: Id | null;
  title: string;
}

/** The free share of the 5-hour window as a short label. */
export function availableLabel(m: Pick<TeamMemberLimits, 'available' | 'fiveHour'>): string {
  if (m.available === null) return shellMessages.t('handoff.limitUnknown');
  return shellMessages.t('handoff.free', { percent: m.available });
}

/**
 * "Hand off…" (PLAN §5a): pick a teammate with free Claude limits (sorted, best candidate
 * suggested) and send them a request; after they accept, the work runs on their account.
 */
export function HandoffDialog({
  target,
  agentId: fixedAgentId,
  prompt: initialPrompt,
  needsPrompt,
  executorId: preselected,
  onSent,
  onClose,
}: {
  target: HandoffTarget;
  /** preselect the executor (Team limits → "Hand off…" at a person) */
  executorId?: Id;
  /** agent of the work (run sources carry their own) */
  agentId?: Id | null;
  prompt?: string;
  /** ask for an instruction (chat / manual) */
  needsPrompt?: boolean;
  /** the request was sent (e.g. a paused run marks itself handed off) */
  onSent?: (handoff: Handoff) => void;
  onClose: () => void;
}) {
  const { t } = shellMessages.useT();
  const { org } = useSession();
  const qc = useQueryClient();
  const limits = useTeamLimits();
  const needsAgent = !fixedAgentId && target.kind !== 'run' && target.kind !== 'workflow_step';
  const agents = useQuery({
    queryKey: ['agents', 'list', org.id],
    enabled: needsAgent,
    queryFn: async () => (await api.get('/api/agents', agentsResponseSchema)).agents,
  });
  const candidates = (limits.data?.members ?? []).filter((m) => !m.me);
  const [executorId, setExecutorId] = useState<Id | null>(preselected ?? null);
  const chosen = executorId ?? limits.data?.suggestedUserId ?? null;
  const [agentId, setAgentId] = useState<Id | ''>(fixedAgentId ?? '');
  const [prompt, setPrompt] = useState(initialPrompt ?? '');
  const [estimate, setEstimate] = useState('');
  const [maxTurns, setMaxTurns] = useState('');
  const [maxMinutes, setMaxMinutes] = useState('');

  const send = useMutation({
    mutationFn: (body: CreateHandoffBody) => api.post('/api/team/handoffs', body, handoffResponseSchema),
    onSuccess: ({ handoff }) => {
      void qc.invalidateQueries({ queryKey: ['team'] });
      toast.success(handoff.status === 'pending' ? t('handoff.sent', { name: handoff.executorName }) : t('handoff.autoAccepted', { name: handoff.executorName }));
      onSent?.(handoff);
      onClose();
    },
    onError: (err) => toast.error(t('handoff.failed'), { description: (err as Error).message }),
  });

  const submit = () => {
    if (!chosen) return;
    send.mutate({
      executorId: chosen,
      ...(agentId ? { agentId } : {}),
      ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
      source: {
        kind: target.kind,
        ...(target.id ? { id: target.id } : {}),
        ...(target.nodeId ? { nodeId: target.nodeId } : {}),
        ...(target.channelId ? { channelId: target.channelId } : {}),
        ...(target.threadId !== undefined ? { threadId: target.threadId } : {}),
        ...(target.conversationId ? { conversationId: target.conversationId } : {}),
        title: target.title,
      },
      estimate: estimate.trim(),
      ...(maxTurns ? { maxTurns: Number(maxTurns) } : {}),
      ...(maxMinutes ? { maxMinutes: Number(maxMinutes) } : {}),
    });
  };

  const canSend = Boolean(chosen) && (!needsAgent || Boolean(agentId)) && (!needsPrompt || Boolean(prompt.trim()));

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('handoff.title')}
      description={t('handoff.description', { title: target.title })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" icon={<Forward className="size-4" />} disabled={!canSend} loading={send.isPending} onClick={submit}>
            {t('handoff.send')}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        {limits.isLoading ? (
          <Spinner />
        ) : candidates.length === 0 ? (
          <p className="text-muted">
            {t('handoff.nobody')}{' '}
            <a href="/settings?tab=team" className="text-accent underline">
              {t('handoff.settingsLink')}
            </a>
            .
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border" role="radiogroup" aria-label={t('handoff.executor')}>
            {candidates.map((m) => {
              const selected = chosen === m.userId;
              const suggested = limits.data?.suggestedUserId === m.userId;
              return (
                <li key={m.userId}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={!m.acceptsRequests}
                    onClick={() => setExecutorId(m.userId)}
                    className={`flex w-full items-center gap-3 px-3 py-2 text-left disabled:opacity-50 ${selected ? 'bg-accent-soft' : 'hover:bg-surface-2'}`}
                  >
                    <Avatar name={m.name} src={m.avatarUrl} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5 font-medium">
                        {m.name}
                        {suggested && (
                          <Badge tone="accent">
                            <Sparkles className="mr-0.5 inline size-3" /> {t('handoff.suggested')}
                          </Badge>
                        )}
                        {m.autoAcceptsViewer && <Badge tone="success">{t('handoff.autoAccepts')}</Badge>}
                        {!m.acceptsRequests && <Badge tone="neutral">{t('handoff.noRequests')}</Badge>}
                      </span>
                      <span className="flex flex-wrap gap-x-2 text-xs text-muted">
                        <span>{availableLabel(m)}</span>
                        {m.sevenDay?.usedPercent != null && <span>{t('handoff.sevenDays', { percent: Math.round(m.sevenDay.usedPercent) })}</span>}
                        {m.devices.some((d) => d.online) && (
                          <span className="inline-flex items-center gap-1">
                            <Laptop className="size-3" /> {t('handoff.deviceOnline')}
                          </span>
                        )}
                      </span>
                    </span>
                    <LimitBar value={m.available} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {needsAgent && (
          <Field label={t('handoff.agent')}>
            {(p) => (
              <Select {...p} value={agentId} onChange={(e) => setAgentId(e.target.value)}>
                <option value="">{t('handoff.pickAgent')}</option>
                {(agents.data ?? []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        {(needsPrompt || target.kind === 'task' || target.kind === 'run') && (
          <Field label={needsPrompt ? t('handoff.prompt') : t('handoff.extra')} help={target.kind === 'run' ? t('handoff.extraHelp') : undefined}>
            {(p) => <Textarea {...p} rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />}
          </Field>
        )}
        <Field label={t('handoff.estimate')} help={t('handoff.estimateHelp')}>
          {(p) => <Input {...p} value={estimate} onChange={(e) => setEstimate(e.target.value)} maxLength={500} />}
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label={t('handoff.maxTurns')}>
            {(p) => <Input {...p} type="number" min={1} max={200} value={maxTurns} onChange={(e) => setMaxTurns(e.target.value)} placeholder={t('handoff.default')} />}
          </Field>
          <Field label={t('handoff.maxMinutes')}>
            {(p) => <Input {...p} type="number" min={1} max={1440} value={maxMinutes} onChange={(e) => setMaxMinutes(e.target.value)} placeholder={t('handoff.noLimit')} />}
          </Field>
        </div>
      </div>
    </Dialog>
  );
}

const MINI_FILL: Record<LimitLevel, string> = { plenty: 'bg-status-done', low: 'bg-status-blocked', critical: 'bg-danger', unknown: 'bg-surface-3' };

/** Compact remaining-limit bar (team lists); same thresholds as `LimitMeter`. */
function LimitBar({ value }: { value: number | null }) {
  const pct = value ?? 0;
  const tone = MINI_FILL[limitLevel(value === null ? null : Math.round(pct))];
  return (
    <span className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-surface-3" aria-hidden>
      <span className={`block h-full ${tone}`} style={{ width: `${value === null ? 0 : pct}%` }} />
    </span>
  );
}

/** "Hand off…" button (task, run, workflow step, chat). */
export function HandoffButton({
  target,
  agentId,
  prompt,
  needsPrompt,
  label,
  ...rest
}: { target: HandoffTarget; agentId?: Id | null; prompt?: string; needsPrompt?: boolean; label?: string } & Omit<ButtonProps, 'onClick' | 'children'>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="ghost" icon={<Forward className="size-4" />} {...rest} onClick={() => setOpen(true)}>
        {label ?? shellMessages.t('handoff.title')}
      </Button>
      {open && (
        <HandoffDialog
          target={target}
          {...(agentId !== undefined ? { agentId } : {})}
          {...(prompt !== undefined ? { prompt } : {})}
          {...(needsPrompt ? { needsPrompt } : {})}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
