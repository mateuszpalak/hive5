import { useEffect, useState } from 'react';
import { Link, useRouter } from '@tanstack/react-router';
import { Check, Forward, Laptop, Settings, Users, X } from 'lucide-react';
import type { Handoff, TeamMemberLimits } from '@hive/contracts';
import { formatDateParts, formatNumber, HandoffDialog, RunnerSelect, ServerSandboxWarning, useSession, useTeamLimits } from '@/shell';
import { Avatar, Badge, Button, Card, CardHeader, Dialog, EmptyState, Field, Input, LimitMeter, PageHeader, Spinner, StatusDot, Textarea, toast } from '@/ui';
import { HANDOFF_STATUS, useCancelHandoff, useDecideHandoff, useHandoff, useHandoffs, useTeamSettings } from './api';
import { memberLimitState, memberWindows } from './limits';
import { teamMessages } from './messages';

const when = (iso: string | null | undefined) => (iso ? formatDateParts(iso, { dateStyle: 'short', timeStyle: 'short' }) : '–');

/** "Team limits" (PLAN §5a): limits people share with me, requests to me and my requests. */
export function TeamPage() {
  const { t, rich } = teamMessages.useT();
  const limits = useTeamLimits();
  const incoming = useHandoffs('incoming');
  const outgoing = useHandoffs('outgoing');
  const settings = useTeamSettings();
  const [askingFor, setAskingFor] = useState<TeamMemberLimits | null>(null);
  const [openId, setOpenId] = useState<string | null>(() => new URLSearchParams(window.location.search).get('handoff'));
  const members = limits.data?.members ?? [];
  const pendingIn = (incoming.data ?? []).filter((h) => h.status === 'pending');

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        icon={<Users />}
        title={t('teamLimits')}
        description={t('page.description')}
        actions={
          <a href="/settings?tab=team">
            <Button size="sm" variant="ghost" icon={<Settings className="size-4" />}>
              {t('page.mySharing')}
            </Button>
          </a>
        }
      />
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
        {settings.data && settings.data.visibility === 'nobody' && (
          <p className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-muted">
            {rich('page.notSharing', {
              link: (
                <a className="text-accent underline" href="/settings?tab=team">
                  {t('page.settingsLink')}
                </a>
              ),
            })}
          </p>
        )}

        {pendingIn.length > 0 && (
          <Card>
            <CardHeader title={t('page.incoming', { count: pendingIn.length })} description={t('page.incomingDescription')} />
            <ul className="divide-y divide-border">
              {pendingIn.map((h) => (
                <HandoffRow key={h.id} h={h} incoming onOpen={() => setOpenId(h.id)} />
              ))}
            </ul>
          </Card>
        )}

        <Card>
          <CardHeader title={t('page.team')} description={t('page.teamDescription')} />
          {limits.isLoading ? (
            <div className="flex justify-center p-6">
              <Spinner />
            </div>
          ) : members.length <= 1 ? (
            <EmptyState className="py-8" icon={<Users />} title={t('page.noneSharing')} description={t('page.noneSharingHint')} />
          ) : null}
          {members.length > 0 && (
            <ul className="divide-y divide-border">
              {members.map((m) => (
                <MemberRow key={m.userId} m={m} suggested={limits.data?.suggestedUserId === m.userId} onAsk={() => setAskingFor(m)} />
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <CardHeader title={t('page.mine')} description={t('page.mineDescription')} />
          {(outgoing.data ?? []).length === 0 ? (
            <p className="p-4 text-sm text-muted">{t('page.mineEmpty')}</p>
          ) : (
            <ul className="divide-y divide-border">
              {(outgoing.data ?? []).map((h) => (
                <HandoffRow key={h.id} h={h} onOpen={() => setOpenId(h.id)} />
              ))}
            </ul>
          )}
        </Card>

        {(incoming.data ?? []).some((h) => h.status !== 'pending') && (
          <Card>
            <CardHeader title={t('page.doneForOthers')} description={t('page.doneForOthersDescription')} />
            <ul className="divide-y divide-border">
              {(incoming.data ?? [])
                .filter((h) => h.status !== 'pending')
                .map((h) => (
                  <HandoffRow key={h.id} h={h} incoming onOpen={() => setOpenId(h.id)} />
                ))}
            </ul>
          </Card>
        )}
      </div>
      {askingFor && <HandoffDialog target={{ kind: 'manual', title: t('page.handoffFor', { name: askingFor.name }) }} needsPrompt executorId={askingFor.userId} onClose={() => setAskingFor(null)} />}
      {openId && <HandoffDetailDialog id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}

/** One person: who they are and whether they take requests, then every usage window as a bar (`LimitMeter`). */
export function MemberRow({
  m,
  suggested,
  onAsk,
  compact = false,
}: {
  m: TeamMemberLimits;
  suggested: boolean;
  onAsk: () => void;
  /** narrow card (Dashboard): at most two meters per row */ compact?: boolean;
}) {
  const { t } = teamMessages.useT();
  const windows = memberWindows(m);
  const state = memberLimitState(windows);
  return (
    <li className="space-y-3 px-4 py-4" data-testid="team-member">
      <div className="flex items-start gap-3">
        <span className="relative mt-0.5 shrink-0">
          <Avatar name={m.name} src={m.avatarUrl} size="sm" />
          <StatusDot status={m.online ? 'online' : 'offline'} className="absolute -right-0.5 -bottom-0.5" />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
            <span className="min-w-0 truncate">{m.name}</span>
            {m.me && <Badge tone="neutral">{t('member.you')}</Badge>}
            {state && <Badge tone={state.tone}>{state.label}</Badge>}
            {suggested && <Badge tone="accent">{t('member.mostFree')}</Badge>}
            {!m.me && (m.acceptsRequests ? <Badge tone="success">{t('member.accepts')}</Badge> : <Badge tone="neutral">{t('member.notAccepts')}</Badge>)}
            {m.autoAcceptsViewer && <Badge>{t('member.autoAccept')}</Badge>}
          </p>
          <p className="flex flex-wrap gap-x-3 text-xs text-muted">
            {m.devices.length ? (
              <span className="inline-flex items-center gap-1">
                <Laptop className="size-3" />
                {t('member.devicesOnline', { online: m.devices.filter((d) => d.online).length, total: m.devices.length })}
              </span>
            ) : (
              <span>{t('member.noDevices')}</span>
            )}
            {m.limits ? <span>{m.limits.stale ? t('member.stale') : t('member.readAt', { when: when(m.limits.fetchedAt) })}</span> : <span>{t('member.noReading')}</span>}
          </p>
        </div>
        {!m.me && (
          <Button size="sm" variant="outline" className="shrink-0" icon={<Forward className="size-4" />} disabled={!m.acceptsRequests} onClick={onAsk}>
            {t('member.ask')}
          </Button>
        )}
      </div>
      <div className={compact ? 'grid gap-x-6 gap-y-4 sm:grid-cols-2 sm:pl-11' : 'grid gap-x-6 gap-y-4 sm:grid-cols-2 sm:pl-11 xl:grid-cols-3'}>
        {windows.map((w) => (
          <LimitMeter key={w.id} label={w.label} usedPercent={w.usedPercent} resetsAt={w.resetsAt} />
        ))}
      </div>
    </li>
  );
}

function usageText(h: Handoff): string | null {
  if (!h.usage) return null;
  const { t } = teamMessages;
  const parts = [
    h.usage.inputTokens != null ? t('usage.in', { count: h.usage.inputTokens }) : null,
    h.usage.outputTokens != null ? t('usage.out', { count: h.usage.outputTokens }) : null,
    h.usage.costUsd != null ? `$${formatNumber(h.usage.costUsd, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : null,
  ].filter(Boolean);
  return parts.length ? t('usage.line', { parts: parts.join(', ') }) : null;
}

function HandoffRow({ h, incoming, onOpen }: { h: Handoff; incoming?: boolean; onOpen: () => void }) {
  const { t } = teamMessages.useT();
  const st = HANDOFF_STATUS[h.status];
  return (
    <li>
      <button type="button" onClick={onOpen} className="flex w-full flex-wrap items-center gap-2 px-4 py-3 text-left hover:bg-surface-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{h.source.title}</p>
          <p className="truncate text-xs text-muted">
            {incoming ? t('row.from', { name: h.requesterName }) : t('row.to', { name: h.executorName })}
            {h.agentName ? t('row.agent', { name: h.agentName }) : ''} · {when(h.createdAt)}
            {usageText(h) ? ` · ${usageText(h)}` : ''}
          </p>
        </div>
        {h.autoAccepted && <Badge>{t('row.auto')}</Badge>}
        <Badge tone={st.tone}>{st.label}</Badge>
      </button>
    </li>
  );
}

/** Details of a request; the executor accepts (where to run, turn cap) or rejects it. */
function HandoffDetailDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = teamMessages.useT();
  const { user } = useSession();
  const router = useRouter();
  const q = useHandoff(id);
  const decide = useDecideHandoff();
  const cancel = useCancelHandoff();
  const settings = useTeamSettings();
  const h = q.data;
  const [runner, setRunner] = useState<string | null>(null);
  const [maxTurns, setMaxTurns] = useState('');
  const [comment, setComment] = useState('');
  useEffect(() => {
    if (settings.data && runner === null) setRunner(settings.data.defaultRunner);
  }, [settings.data, runner]);
  useEffect(() => {
    if (h?.maxTurns) setMaxTurns(String(h.maxTurns));
  }, [h?.maxTurns]);
  const close = () => {
    const url = new URL(window.location.href);
    if (url.searchParams.has('handoff')) {
      url.searchParams.delete('handoff');
      window.history.replaceState({}, '', url.toString());
    }
    onClose();
  };
  const mine = h?.executorId === user.id;
  const pending = h?.status === 'pending';
  const act = (decision: 'accept' | 'reject') =>
    decide.mutate(
      { id, decision, ...(decision === 'accept' ? { runnerTarget: runner ?? 'my-device', maxTurns: maxTurns ? Number(maxTurns) : null } : comment.trim() ? { comment: comment.trim() } : {}) },
      {
        onSuccess: ({ handoff }) => {
          toast.success(decision === 'accept' ? t('accepted') : t('rejected'));
          close();
          if (decision === 'accept' && handoff.runId) router.history.push(`/agents/runs/${handoff.runId}`);
        },
        onError: (err) => toast.error(t('decisionFailed'), { description: (err as Error).message }),
      },
    );
  return (
    <Dialog
      open
      onClose={close}
      title={t('detail.title')}
      footer={
        h && mine && pending ? (
          <>
            <Button variant="ghost" icon={<X className="size-4" />} loading={decide.isPending && decide.variables?.decision === 'reject'} onClick={() => act('reject')}>
              {t('reject')}
            </Button>
            <Button variant="primary" icon={<Check className="size-4" />} loading={decide.isPending && decide.variables?.decision === 'accept'} onClick={() => act('accept')}>
              {t('accept')}
            </Button>
          </>
        ) : h && ((pending && h.requesterId === user.id) || h.status === 'running') ? (
          <Button
            variant="ghost"
            loading={cancel.isPending}
            onClick={() => cancel.mutate(id, { onSuccess: close, onError: (err) => toast.error(t('detail.failed'), { description: (err as Error).message }) })}
          >
            {h.status === 'running' ? t('detail.stop') : t('detail.cancel')}
          </Button>
        ) : (
          <Button variant="primary" onClick={close}>
            {t('detail.close')}
          </Button>
        )
      }
    >
      {q.isLoading ? (
        <Spinner />
      ) : !h ? (
        <p className="text-sm text-danger">{t('detail.notFound')}</p>
      ) : (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={HANDOFF_STATUS[h.status].tone}>{HANDOFF_STATUS[h.status].label}</Badge>
            <span className="text-muted">
              {h.requesterName} → {h.executorName} · {when(h.createdAt)}
            </span>
          </div>
          <p className="font-medium">{h.source.title}</p>
          {h.agentName && <p className="text-muted">{t('detail.agent', { name: h.agentName })}</p>}
          {h.estimate && <p className="text-muted">{t('detail.scope', { scope: h.estimate })}</p>}
          {h.prompt && <pre className="max-h-48 overflow-auto rounded-lg bg-surface-2 p-2 text-xs whitespace-pre-wrap">{h.prompt}</pre>}
          {h.comment && <p className="text-muted">{t('detail.comment', { comment: h.comment })}</p>}
          {usageText(h) && <p className="text-muted">{usageText(h)}</p>}
          {h.source.link && (
            <button
              type="button"
              className="text-accent underline"
              onClick={() => {
                close();
                router.history.push(h.source.link!);
              }}
            >
              {t('detail.openSource')}
            </button>
          )}
          {h.runId && (
            <p>
              <Link to="/agents/runs/$runId" params={{ runId: h.runId }} className="text-accent underline" onClick={close}>
                {t('detail.run')}
              </Link>
            </p>
          )}
          {mine && pending && (
            <>
              <p className="rounded-md bg-accent-soft px-3 py-2 text-xs text-muted">{t('detail.note', { when: when(h.expiresAt) })}</p>
              <Field label={t('detail.where')}>
                {(p) => (
                  <>
                    <RunnerSelect {...p} value={runner} onChange={(v) => setRunner(v ?? 'my-device')} />
                    <ServerSandboxWarning target={runner} />
                  </>
                )}
              </Field>
              <Field label={t('detail.maxTurns')}>
                {(p) => <Input {...p} type="number" min={1} max={200} value={maxTurns} onChange={(e) => setMaxTurns(e.target.value)} placeholder={t('byDefault')} />}
              </Field>
              <Field label={t('detail.rejectComment')}>{(p) => <Textarea {...p} rows={2} value={comment} onChange={(e) => setComment(e.target.value)} />}</Field>
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}
