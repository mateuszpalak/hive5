import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { channelRouterSettings, ROUTER_MAX_PER_HOUR_LIMIT, ROUTER_OUTCOME_LABELS, ROUTER_SIGNAL_LABELS, type Id, type RouterDecision, type RouterOutcome } from '@hive/contracts';
import { useServerCapability, useSession } from '@/shell';
import { Badge, Button, Field, Input, Spinner, Switch, toast, type BadgeTone } from '@/ui';
import { chatApi, chatKeys } from '../api';
import { fullDateLabel, timeLabel } from '../format';
import { useLookup } from '../hooks';
import type { ChannelMemberInfo, ChannelSummary } from '../types';

const OUTCOME_TONE: Record<RouterOutcome, BadgeTone> = {
  invoked: 'success',
  passed: 'neutral',
  below_threshold: 'neutral',
  no_candidates: 'neutral',
  rate_limited: 'warning',
  payer_skipped: 'warning',
  judge_failed: 'danger',
  agent_failed: 'danger',
};

const topicsText = (list: string[] | undefined) => (list ?? []).join(', ');
const parseTopics = (text: string) =>
  text
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);

/**
 * Idea F3: „Agenci mogą odpowiadać bez @wzmianki” — off by default, set by the channel's owners and
 * admins. Everyone sees whether it is on; managers also see the decision log.
 */
export function RouterSettings(props: { channel: ChannelSummary; canManage: boolean; members: ChannelMemberInfo[] | undefined }) {
  // PLQ-421: a server without the router keeps answering @mentions only — say so instead of a switch that fails
  if (useServerCapability('channel-router') === false) return <ServerLacksRouter />;
  return <RouterSettingsForm {...props} />;
}

export function ServerLacksRouter() {
  return (
    <div className="flex gap-2.5 rounded-xl border border-border bg-surface-2 p-3 text-xs text-muted" role="note">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
      <p>
        <span className="font-medium text-fg">Ten serwer Hive5 nie obsługuje jeszcze odpowiedzi bez @wzmianki.</span> Agenci odpowiadają tylko, gdy ktoś ich oznaczy. Poproś administratora o
        aktualizację serwera, aby to włączyć.
      </p>
    </div>
  );
}

function RouterSettingsForm({ channel, canManage, members }: { channel: ChannelSummary; canManage: boolean; members: ChannelMemberInfo[] | undefined }) {
  const { org } = useSession();
  const qc = useQueryClient();
  const saved = channelRouterSettings(channel.agentRouter);
  const [enabled, setEnabled] = useState(saved.enabled);
  const [maxPerHour, setMaxPerHour] = useState(String(saved.maxPerHour));
  const [topics, setTopics] = useState<Record<Id, string>>({});
  const agents = (members ?? []).filter((m) => m.kind === 'agent');

  useEffect(() => {
    setEnabled(saved.enabled);
    setMaxPerHour(String(saved.maxPerHour));
    setTopics(Object.fromEntries(Object.entries(saved.topics).map(([id, list]) => [id, topicsText(list)])));
    // reset when the stored settings change (after a save or a realtime update)
  }, [channel.id, JSON.stringify(channel.agentRouter ?? null)]); // eslint-disable-line react-hooks/exhaustive-deps

  const max = Number(maxPerHour);
  const maxValid = Number.isInteger(max) && max >= 1 && max <= ROUTER_MAX_PER_HOUR_LIMIT;
  const nextTopics: Record<Id, string[]> = {};
  for (const a of agents) {
    const list = parseTopics(topics[a.id] ?? '');
    if (list.length) nextTopics[a.id] = list;
  }
  const dirty = enabled !== saved.enabled || (maxValid && max !== saved.maxPerHour) || agents.some((a) => topicsText(nextTopics[a.id]) !== topicsText(saved.topics[a.id]));

  const save = useMutation({
    mutationFn: () => chatApi.updateChannel(channel.id, { agentRouter: { enabled, maxPerHour: max, topics: nextTopics } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: chatKeys.channels(org.id) });
      void qc.invalidateQueries({ queryKey: chatKeys.channel(channel.id) });
      toast.success(enabled ? 'Agenci mogą odpowiadać bez @wzmianki' : 'Agenci odpowiadają tylko na @wzmianki');
    },
    onError: (err) => toast.error('Nie udało się zapisać', { description: (err as Error).message }),
  });

  return (
    <div className="space-y-5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <p id="router-switch-label" className="text-sm font-medium text-fg">
            Agenci mogą odpowiadać bez @wzmianki
          </p>
          <p className="text-xs text-muted">
            Gdy ktoś napisze na kanale, nie oznaczając nikogo, Hive5 sprawdza, czy wiadomość pasuje do któregoś z agentów tego kanału. Odpowiada najwyżej jeden, a jeśli uzna, że to nie do niego, nic
            nie pisze.
          </p>
        </div>
        <Switch checked={enabled} onChange={setEnabled} disabled={!canManage} label="Agenci mogą odpowiadać bez @wzmianki" />
      </div>

      <div className="flex gap-2.5 rounded-xl border border-border bg-surface-2 p-3 text-xs text-muted">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-fg/70" aria-hidden />
        <p>
          <span className="font-medium text-fg">Płaci osoba, która napisała wiadomość.</span> Krótka ocena, kto pasuje, i odpowiedź agenta idą z jej limitu Claude, tak jak przy @wzmiance. Jeśli nie ma
          połączonego konta albo limitu, agent po prostu nie odpowie.
        </p>
      </div>

      {canManage ? (
        <>
          <Field
            label="Najwyżej odpowiedzi na godzinę"
            help="Dotyczy tylko odpowiedzi bez @wzmianki w tym kanale. @wzmianki działają jak dotąd."
            {...(!maxValid ? { error: `Wpisz liczbę od 1 do ${ROUTER_MAX_PER_HOUR_LIMIT}` } : {})}
          >
            {(p) => <Input {...p} type="number" inputMode="numeric" min={1} max={ROUTER_MAX_PER_HOUR_LIMIT} className="w-28" value={maxPerHour} onChange={(e) => setMaxPerHour(e.target.value)} />}
          </Field>
          {agents.length > 0 ? (
            <div className="space-y-3">
              <div className="space-y-1">
                <p className="text-sm font-medium text-fg">Tematy agentów w tym kanale</p>
                <p className="text-xs text-muted">
                  Agent jest brany pod uwagę, gdy wiadomość dotyczy jego tematu, roli lub umiejętności albo gdy niedawno pisał w tej rozmowie. Tematy oddziel przecinkami.
                </p>
              </div>
              {agents.map((a) => (
                <Field key={a.id} label={a.name}>
                  {(p) => <Input {...p} value={topics[a.id] ?? ''} placeholder="np. testy, release, CI" maxLength={400} onChange={(e) => setTopics((t) => ({ ...t, [a.id]: e.target.value }))} />}
                </Field>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted">W kanale nie ma jeszcze agentów. Dodaj ich w zakładce „Członkowie”.</p>
          )}
          <div className="flex justify-end">
            <Button variant="primary" disabled={!dirty || !maxValid} loading={save.isPending} onClick={() => save.mutate()}>
              Zapisz
            </Button>
          </div>
          <DecisionLog channelId={channel.id} />
        </>
      ) : (
        <p className="text-xs text-muted">{saved.enabled ? 'Włączone. Zmienić to mogą właściciele kanału i administratorzy.' : 'Wyłączone. Włączyć to mogą właściciele kanału i administratorzy.'}</p>
      )}
    </div>
  );
}

function DecisionLog({ channelId }: { channelId: Id }) {
  const log = useQuery({ queryKey: chatKeys.routerLog(channelId), queryFn: () => chatApi.routerLog(channelId) });
  const lookup = useLookup();
  return (
    <section className="space-y-2 border-t border-border pt-4">
      <h3 className="text-sm font-medium text-fg">Ostatnie decyzje</h3>
      {log.isLoading ? (
        <div className="grid place-items-center py-6">
          <Spinner />
        </div>
      ) : log.isError ? (
        <p className="text-xs text-danger">Nie udało się wczytać dziennika. {(log.error as Error).message}</p>
      ) : !log.data?.length ? (
        <p className="text-xs text-muted">Pusto. Decyzje pojawią się tu po pierwszej wiadomości bez @wzmianki.</p>
      ) : (
        <ul className="max-h-72 divide-y divide-border overflow-y-auto rounded-xl border border-border">
          {log.data.slice(0, 30).map((d) => (
            <DecisionRow key={d.id} d={d} agentName={(id) => lookup.agentName(id)} userName={(id) => lookup.userName(id)} />
          ))}
        </ul>
      )}
    </section>
  );
}

function DecisionRow({ d, agentName, userName }: { d: RouterDecision; agentName: (id: Id) => string; userName: (id: Id) => string }) {
  const considered = d.candidates
    .map((c) => `${agentName(c.agentId)}${typeof c.score === 'number' ? ` ${Math.round(c.score * 100)}%` : ''} (${c.signals.map((s) => ROUTER_SIGNAL_LABELS[s]).join(', ')})`)
    .join('; ');
  return (
    <li className="space-y-1 px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={OUTCOME_TONE[d.outcome]}>{ROUTER_OUTCOME_LABELS[d.outcome]}</Badge>
        {d.agentId && <span className="font-medium text-fg">{agentName(d.agentId)}</span>}
        {typeof d.score === 'number' && <span className="text-subtle tabular-nums">{Math.round(d.score * 100)}%</span>}
        <span className="ml-auto text-subtle" title={fullDateLabel(d.createdAt)}>
          {userName(d.authorId)} · <time dateTime={d.createdAt}>{timeLabel(d.createdAt)}</time>
        </span>
      </div>
      {d.reason && <p className="text-muted">{d.reason}</p>}
      {considered && <p className="text-subtle">Brani pod uwagę: {considered}</p>}
    </li>
  );
}
