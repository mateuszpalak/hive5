import { agentsResponseSchema, handoffResponseSchema, teamLimitsResponseSchema, errorMessage } from '@hive/contracts';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Forward } from 'lucide-react';
import type { CreateHandoffBody, Id, TeamMemberLimits } from '@hive/contracts';
import { api, useSession, type HandoffButtonProps, type HandoffDialogProps } from '@/shell';
import { Avatar, Button, Choice, cn, Dialog, Field, Input, Select, Spinner, StatusDot, Textarea, toast } from '@/ui';
import { handoffMessages } from './handoff.messages';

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

export function availableLabel(m: Pick<TeamMemberLimits, 'available' | 'fiveHour'>): string {
  if (m.available === null) return handoffMessages.t('handoff.limitUnknown');
  return handoffMessages.t('handoff.free', { percent: m.available });
}

export function HandoffDialog({ target, agentId: fixedAgentId, prompt: initialPrompt, needsPrompt, executorId: preselected, onSent, onClose }: HandoffDialogProps) {
  const { t } = handoffMessages.useT();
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
    onError: (err) => toast.error(t('handoff.failed'), { description: errorMessage(err) }),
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

  const chosenMember = candidates.find((m) => m.userId === chosen) ?? null;
  const chosenName = chosenMember?.acceptsRequests ? chosenMember.name : null;
  const canSend = Boolean(chosenMember?.acceptsRequests) && (!needsAgent || Boolean(agentId)) && (!needsPrompt || Boolean(prompt.trim()));

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('handoff.titleFor', { title: target.title })}
      description={t('handoff.description')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" icon={<Forward className="size-4" />} disabled={!canSend} loading={send.isPending} onClick={submit}>
            {chosenName ? t('handoff.sendTo', { name: chosenName }) : t('handoff.send')}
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
            <a href="/settings?tab=team" className="text-link underline">
              {t('handoff.settingsLink')}
            </a>
            .
          </p>
        ) : (
          <div className="space-y-1.5">
            <p className="text-small text-muted">{t('handoff.whoRuns')}</p>
            <div role="radiogroup" aria-label={t('handoff.executor')} className="space-y-1.5">
              {byFreeLimit(candidates).map((m) => (
                <CandidateChoice key={m.userId} m={m} checked={chosen === m.userId} suggested={limits.data?.suggestedUserId === m.userId} onPick={() => setExecutorId(m.userId)} />
              ))}
            </div>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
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
          <Field label={t('handoff.estimate')}>{(p) => <Input {...p} value={estimate} onChange={(e) => setEstimate(e.target.value)} maxLength={500} placeholder={t('handoff.estimateHelp')} />}</Field>
          <Field label={t('handoff.maxTurns')}>
            {(p) => <Input {...p} type="number" min={1} max={200} value={maxTurns} onChange={(e) => setMaxTurns(e.target.value)} placeholder={t('handoff.default')} />}
          </Field>
          <Field label={t('handoff.maxMinutes')}>
            {(p) => <Input {...p} type="number" min={1} max={1440} value={maxMinutes} onChange={(e) => setMaxMinutes(e.target.value)} placeholder={t('handoff.noLimit')} />}
          </Field>
        </div>
        {(needsPrompt || target.kind === 'task' || target.kind === 'run') && (
          <Field label={needsPrompt ? t('handoff.prompt') : t('handoff.extra')} help={target.kind === 'run' ? t('handoff.extraHelp') : undefined}>
            {(p) => <Textarea {...p} rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />}
          </Field>
        )}
      </div>
    </Dialog>
  );
}

export function byFreeLimit<T extends Pick<TeamMemberLimits, 'available' | 'acceptsRequests' | 'name'>>(members: T[]): T[] {
  return [...members].sort((a, b) => Number(b.acceptsRequests) - Number(a.acceptsRequests) || (b.available ?? -1) - (a.available ?? -1) || a.name.localeCompare(b.name));
}

function CandidateChoice({ m, checked, suggested, onPick }: { m: TeamMemberLimits; checked: boolean; suggested: boolean; onPick: () => void }) {
  const { t } = handoffMessages.useT();
  const tag = !m.acceptsRequests ? t('handoff.noRequests') : m.available === 0 ? t('handoff.usedUp') : suggested ? t('handoff.suggested') : m.autoAcceptsViewer ? t('handoff.autoAccepts') : '';
  const week = m.sevenDay?.usedPercent != null ? t('handoff.sevenDays', { percent: Math.round(m.sevenDay.usedPercent) }) : '';
  return (
    <Choice layout="row" checked={checked} unavailable={!m.acceptsRequests} onChange={onPick} className="text-sm">
      <span aria-hidden className={cn('grid size-3.5 shrink-0 place-items-center rounded-full border-[1.5px]', checked ? 'border-honey' : 'border-line-strong')}>
        {checked && <span className="size-1.5 rounded-full bg-honey" />}
      </span>
      <Avatar name={m.name} src={m.avatarUrl} size="xs" />
      <span className="min-w-0 flex-1 truncate">{m.name}</span>
      {m.devices.some((d) => d.online) && <StatusDot status="online" />}
      <span className="shrink-0 font-mono text-xs text-muted tabular-nums" title={week || undefined}>
        {availableLabel(m)}
      </span>
      <span className="hidden w-28 shrink-0 truncate text-right text-xs text-subtle sm:block">{tag}</span>
    </Choice>
  );
}

export function HandoffButton({ target, agentId, prompt, needsPrompt, label, ...rest }: HandoffButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="ghost" icon={<Forward className="size-4" />} {...rest} onClick={() => setOpen(true)}>
        {label ?? handoffMessages.t('handoff.title')}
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
