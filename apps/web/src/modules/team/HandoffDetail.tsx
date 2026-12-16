import { useEffect, useState } from 'react';
import { Link, useRouter } from '@tanstack/react-router';
import { Check, X } from 'lucide-react';
import type { Handoff } from '@hive/contracts';
import { formatDateParts, formatNumber, RunnerField, useSession } from '@/shell';
import { Badge, Button, Dialog, Field, Input, ListRow, Spinner, Textarea, toast } from '@/ui';
import { HANDOFF_STATUS, useCancelHandoff, useDecideHandoff, useHandoff, useTeamSettings } from './api';
import { teamMessages } from './messages';
import { errorMessage } from '@hive/contracts';

export const when = (iso: string | null | undefined) => (iso ? formatDateParts(iso, { dateStyle: 'short', timeStyle: 'short' }) : '–');

export function usageText(h: Handoff): string | null {
  if (!h.usage) return null;
  const { t } = teamMessages;
  const parts = [
    h.usage.inputTokens != null ? t('usage.in', { count: h.usage.inputTokens }) : null,
    h.usage.outputTokens != null ? t('usage.out', { count: h.usage.outputTokens }) : null,
    h.usage.costUsd != null ? `$${formatNumber(h.usage.costUsd, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : null,
  ].filter(Boolean);
  return parts.length ? t('usage.line', { parts: parts.join(', ') }) : null;
}

export function HandoffRow({ h, incoming, onOpen }: { h: Handoff; incoming?: boolean; onOpen: () => void }) {
  const { t } = teamMessages.useT();
  const st = HANDOFF_STATUS[h.status];
  return (
    <ListRow
      onClick={onOpen}
      title={h.source.title}
      description={
        <>
          {incoming ? t('row.from', { name: h.requesterName }) : t('row.to', { name: h.executorName })}
          {h.agentName ? t('row.agent', { name: h.agentName }) : ''} · {when(h.createdAt)}
          {usageText(h) ? ` · ${usageText(h)}` : ''}
        </>
      }
      meta={
        <>
          {h.autoAccepted && <Badge>{t('row.auto')}</Badge>}
          <Badge tone={st.tone}>{st.label}</Badge>
        </>
      }
    />
  );
}

export function HandoffDetailDialog({ id, onClose }: { id: string; onClose: () => void }) {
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
        onError: (err) => toast.error(t('decisionFailed'), { description: errorMessage(err) }),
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
            onClick={() => cancel.mutate(id, { onSuccess: close, onError: (err) => toast.error(t('detail.failed'), { description: errorMessage(err) }) })}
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
              <RunnerField label={t('detail.where')} value={runner} onChange={(v) => setRunner(v ?? 'my-device')} />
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
