import { useEffect, useState } from 'react';
import { Link, useRouter } from '@tanstack/react-router';
import { Check, Forward, Laptop, Settings, Users, X } from 'lucide-react';
import type { Handoff, TeamMemberLimits } from '@hive/contracts';
import { HandoffDialog, LimitBar, RunnerSelect, useSession, useTeamLimits } from '@/shell';
import { Avatar, Badge, Button, Card, CardHeader, Dialog, EmptyState, Field, Input, PageHeader, Spinner, StatusDot, Textarea, toast } from '@/ui';
import { HANDOFF_STATUS, useCancelHandoff, useDecideHandoff, useHandoff, useHandoffs, useTeamSettings } from './api';

const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' }) : '—');

function resetIn(iso: string | null | undefined): string {
  if (!iso) return '';
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return 'reset teraz';
  const h = Math.floor(ms / 3600_000);
  const m = Math.round((ms % 3600_000) / 60_000);
  return h >= 24 ? `reset za ${Math.round(h / 24)} d` : h ? `reset za ${h} h ${m} min` : `reset za ${m} min`;
}

/** „Limity zespołu” (PLAN §5a): limits people share with me, requests to me and my requests. */
export function TeamPage() {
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
        title="Limity zespołu"
        description="Kto ma wolny limit Claude i przyjmuje zlecenia — zleć pracę, która nie ruszyła przez wyczerpany limit."
        actions={
          <a href="/settings?tab=team">
            <Button size="sm" variant="ghost" icon={<Settings className="size-4" />}>
              Moje udostępnianie
            </Button>
          </a>
        }
      />
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
        {settings.data && settings.data.visibility === 'nobody' && (
          <p className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-muted">
            Nie udostępniasz swoich limitów. Włącz to w{' '}
            <a className="text-accent underline" href="/settings?tab=team">
              Ustawienia → Limity zespołu
            </a>
            , żeby inni mogli zlecać Ci pracę.
          </p>
        )}

        {pendingIn.length > 0 && (
          <Card>
            <CardHeader
              title={`Prośby do Ciebie (${pendingIn.length})`}
              description="Przyjęta praca wykona się na Twoim koncie Claude (i opcjonalnie urządzeniu). Możesz ją przerwać w każdej chwili."
            />
            <ul className="divide-y divide-border">
              {pendingIn.map((h) => (
                <HandoffRow key={h.id} h={h} incoming onOpen={() => setOpenId(h.id)} />
              ))}
            </ul>
          </Card>
        )}

        <Card>
          <CardHeader title="Zespół" description="Okno 5 h i 7 dni (procent użycia, reset), urządzenia online, przyjmowanie zleceń." />
          {limits.isLoading ? (
            <div className="flex justify-center p-6">
              <Spinner />
            </div>
          ) : members.length <= 1 ? (
            <EmptyState className="py-8" icon={<Users />} title="Nikt nie udostępnia Ci limitów" description="Gdy współpracownicy włączą udostępnianie, zobaczysz tu ich wolne limity." />
          ) : null}
          {members.length > 0 && (
            <ul className="divide-y divide-border">
              {members.map((m) => (
                <li key={m.userId} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <span className="relative">
                    <Avatar name={m.name} src={m.avatarUrl} size="sm" />
                    <StatusDot status={m.online ? 'online' : 'offline'} className="absolute -right-0.5 -bottom-0.5" />
                  </span>
                  <div className="min-w-40 flex-1">
                    <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                      {m.name}
                      {m.me && <Badge tone="neutral">Ty</Badge>}
                      {limits.data?.suggestedUserId === m.userId && <Badge tone="accent">najwięcej wolnego</Badge>}
                      {!m.me && (m.acceptsRequests ? <Badge tone="success">przyjmuje zlecenia</Badge> : <Badge tone="neutral">nie przyjmuje zleceń</Badge>)}
                      {m.autoAcceptsViewer && <Badge>auto-akceptacja</Badge>}
                    </p>
                    <p className="flex flex-wrap gap-x-3 text-xs text-muted">
                      {m.devices.length ? (
                        <span className="inline-flex items-center gap-1">
                          <Laptop className="size-3" />
                          {m.devices.filter((d) => d.online).length}/{m.devices.length} urządzeń online
                        </span>
                      ) : (
                        <span>brak urządzeń</span>
                      )}
                      {m.limits?.stale && <span>limity sprzed chwili</span>}
                    </p>
                  </div>
                  <Window label="5 h" w={m.fiveHour} />
                  <Window label="7 dni" w={m.sevenDay} />
                  {!m.me && (
                    <Button size="sm" variant="outline" icon={<Forward className="size-4" />} disabled={!m.acceptsRequests} onClick={() => setAskingFor(m)}>
                      Zleć…
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <CardHeader title="Moje zlecenia" description="Prośby wysłane do innych, ich status i zużycie." />
          {(outgoing.data ?? []).length === 0 ? (
            <p className="p-4 text-sm text-muted">Nie zlecałeś(-aś) jeszcze pracy.</p>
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
            <CardHeader title="Wykonane dla innych" description="Praca na Twoim koncie zleconą przez zespół (audyt: kto, kiedy, ile)." />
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
      {askingFor && <HandoffDialog target={{ kind: 'manual', title: `Zlecenie dla ${askingFor.name}` }} needsPrompt executorId={askingFor.userId} onClose={() => setAskingFor(null)} />}
      {openId && <HandoffDetailDialog id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}

function Window({ label, w }: { label: string; w: { usedPercent: number | null; resetsAt: string | null } | null }) {
  const free = w?.usedPercent == null ? null : Math.max(0, Math.round(100 - w.usedPercent));
  return (
    <div className="w-28 text-xs" title={w?.resetsAt ? resetIn(w.resetsAt) : undefined}>
      <div className="flex justify-between text-muted">
        <span>{label}</span>
        <span>{w?.usedPercent == null ? 'nieznane' : `${Math.round(w.usedPercent)}%`}</span>
      </div>
      <LimitBar value={free} />
      <div className="truncate text-xs text-muted">{resetIn(w?.resetsAt)}</div>
    </div>
  );
}

function usageText(h: Handoff): string | null {
  if (!h.usage) return null;
  const parts = [
    h.usage.inputTokens != null ? `${h.usage.inputTokens} wej.` : null,
    h.usage.outputTokens != null ? `${h.usage.outputTokens} wyj.` : null,
    h.usage.costUsd != null ? `$${h.usage.costUsd.toFixed(2)}` : null,
  ].filter(Boolean);
  return parts.length ? `zużycie: ${parts.join(', ')}` : null;
}

function HandoffRow({ h, incoming, onOpen }: { h: Handoff; incoming?: boolean; onOpen: () => void }) {
  const st = HANDOFF_STATUS[h.status];
  return (
    <li>
      <button type="button" onClick={onOpen} className="flex w-full flex-wrap items-center gap-2 px-4 py-3 text-left hover:bg-surface-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{h.source.title}</p>
          <p className="truncate text-xs text-muted">
            {incoming ? `od ${h.requesterName}` : `do ${h.executorName}`}
            {h.agentName ? ` · agent ${h.agentName}` : ''} · {when(h.createdAt)}
            {usageText(h) ? ` · ${usageText(h)}` : ''}
          </p>
        </div>
        {h.autoAccepted && <Badge>automatycznie</Badge>}
        <Badge tone={st.tone}>{st.label}</Badge>
      </button>
    </li>
  );
}

/** Details of a request; the executor accepts (where to run, turn cap) or rejects it. */
function HandoffDetailDialog({ id, onClose }: { id: string; onClose: () => void }) {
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
      { id, decision, ...(decision === 'accept' ? { runnerTarget: runner ?? 'server', maxTurns: maxTurns ? Number(maxTurns) : null } : comment.trim() ? { comment: comment.trim() } : {}) },
      {
        onSuccess: ({ handoff }) => {
          toast.success(decision === 'accept' ? 'Przyjęto — praca ruszyła na Twoim koncie' : 'Odrzucono prośbę');
          close();
          if (decision === 'accept' && handoff.runId) router.history.push(`/agents/runs/${handoff.runId}`);
        },
        onError: (err) => toast.error('Nie udało się zapisać decyzji', { description: (err as Error).message }),
      },
    );
  return (
    <Dialog
      open
      onClose={close}
      title="Zlecenie wykonania"
      footer={
        h && mine && pending ? (
          <>
            <Button variant="ghost" icon={<X className="size-4" />} loading={decide.isPending && decide.variables?.decision === 'reject'} onClick={() => act('reject')}>
              Odrzuć
            </Button>
            <Button variant="primary" icon={<Check className="size-4" />} loading={decide.isPending && decide.variables?.decision === 'accept'} onClick={() => act('accept')}>
              Przyjmij
            </Button>
          </>
        ) : h && ((pending && h.requesterId === user.id) || h.status === 'running') ? (
          <Button
            variant="ghost"
            loading={cancel.isPending}
            onClick={() => cancel.mutate(id, { onSuccess: close, onError: (err) => toast.error('Nie udało się', { description: (err as Error).message }) })}
          >
            {h.status === 'running' ? 'Przerwij pracę' : 'Anuluj prośbę'}
          </Button>
        ) : (
          <Button variant="primary" onClick={close}>
            Zamknij
          </Button>
        )
      }
    >
      {q.isLoading ? (
        <Spinner />
      ) : !h ? (
        <p className="text-sm text-danger">Nie znaleziono zlecenia.</p>
      ) : (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={HANDOFF_STATUS[h.status].tone}>{HANDOFF_STATUS[h.status].label}</Badge>
            <span className="text-muted">
              {h.requesterName} → {h.executorName} · {when(h.createdAt)}
            </span>
          </div>
          <p className="font-medium">{h.source.title}</p>
          {h.agentName && <p className="text-muted">Agent: {h.agentName}</p>}
          {h.estimate && <p className="text-muted">Zakres: {h.estimate}</p>}
          {h.prompt && <pre className="max-h-48 overflow-auto rounded-lg bg-surface-2 p-2 text-xs whitespace-pre-wrap">{h.prompt}</pre>}
          {h.comment && <p className="text-muted">Komentarz: {h.comment}</p>}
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
              Otwórz źródło
            </button>
          )}
          {h.runId && (
            <p>
              <Link to="/agents/runs/$runId" params={{ runId: h.runId }} className="text-accent underline" onClick={close}>
                Przebieg agenta
              </Link>
            </p>
          )}
          {mine && pending && (
            <>
              <p className="rounded-md bg-accent-soft px-3 py-2 text-xs text-muted">
                Agent dostanie tylko przekazany kontekst i zakres wiedzy zlecającego; zgody na narzędzia będą trafiać do Ciebie. Wygasa {when(h.expiresAt)}.
              </p>
              <Field label="Gdzie wykonać">{(p) => <RunnerSelect {...p} value={runner} onChange={(v) => setRunner(v ?? 'server')} />}</Field>
              <Field label="Maks. tur">{(p) => <Input {...p} type="number" min={1} max={200} value={maxTurns} onChange={(e) => setMaxTurns(e.target.value)} placeholder="domyślnie" />}</Field>
              <Field label="Komentarz przy odrzuceniu">{(p) => <Textarea {...p} rows={2} value={comment} onChange={(e) => setComment(e.target.value)} />}</Field>
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}
