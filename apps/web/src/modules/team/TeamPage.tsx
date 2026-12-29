import { useState, type ReactNode } from 'react';
import { Users } from 'lucide-react';
import type { Handoff, TeamMemberLimits, TeamSettings } from '@hive/contracts';
import { Badge, Button, Card, cn, ListEmpty, ListGroup, PAGE_WIDTH, PageHeader, Spinner, Switch, toast } from '@/ui';
import { HandoffDialog, useTeamLimits } from './HandoffDialog';
import { useDecideHandoff, useHandoffs, useSaveTeamSettings, useTeamSettings } from './api';
import { HandoffDetailDialog, HandoffRow, when } from './HandoffDetail';
import { MemberTable } from './MemberTable';
import { teamMessages } from './messages';
import { errorMessage } from '@hive/contracts';

export function TeamPage() {
  const { t } = teamMessages.useT();
  const limits = useTeamLimits();
  const incoming = useHandoffs('incoming');
  const outgoing = useHandoffs('outgoing');
  const [askingFor, setAskingFor] = useState<TeamMemberLimits | null>(null);
  const [openId, setOpenId] = useState<string | null>(() => new URLSearchParams(window.location.search).get('handoff'));
  const members = limits.data?.members ?? [];
  const pendingIn = (incoming.data ?? []).filter((h) => h.status === 'pending');
  const doneForOthers = (incoming.data ?? []).filter((h) => h.status !== 'pending');
  const mine = outgoing.data ?? [];

  return (
    <div className="flex h-full flex-col">
      <PageHeader width="wide" title={t('page.title')} description={t('page.description')} />
      <div className="min-h-0 flex-1 overflow-y-auto pb-8">
        <div className={cn('mx-auto w-full space-y-7 px-4 sm:px-6', PAGE_WIDTH.wide)}>
          <SharingBar />

          {pendingIn.length > 0 && (
            <div className="space-y-2">
              {pendingIn.map((h) => (
                <RequestCard key={h.id} h={h} onOpen={() => setOpenId(h.id)} />
              ))}
            </div>
          )}

          <section aria-label={t('page.title')}>
            {limits.isLoading ? (
              <div className="flex justify-center p-6">
                <Spinner />
              </div>
            ) : (
              <>
                {members.length > 0 && <MemberTable members={members} suggestedUserId={limits.data?.suggestedUserId ?? null} onAsk={setAskingFor} />}
                {members.length <= 1 && (
                  <ListEmpty icon={<Users />} className="mt-3">
                    {t('page.noneSharingHint')}
                  </ListEmpty>
                )}
              </>
            )}
          </section>

          <div className={cn('grid gap-7 lg:grid-cols-2 lg:gap-6', limits.isLoading && 'hidden')}>
            <Section title={t('page.mine')} description={t('page.mineDescription')}>
              {mine.length === 0 ? (
                <ListEmpty>{t('page.mineEmpty')}</ListEmpty>
              ) : (
                <ListGroup>
                  {mine.map((h) => (
                    <HandoffRow key={h.id} h={h} onOpen={() => setOpenId(h.id)} />
                  ))}
                </ListGroup>
              )}
            </Section>
            {doneForOthers.length > 0 && (
              <Section title={t('page.doneForOthers')} description={t('page.doneForOthersDescription')}>
                <ListGroup>
                  {doneForOthers.map((h) => (
                    <HandoffRow key={h.id} h={h} incoming onOpen={() => setOpenId(h.id)} />
                  ))}
                </ListGroup>
              </Section>
            )}
          </div>
        </div>
      </div>
      {askingFor && <HandoffDialog target={{ kind: 'manual', title: t('page.handoffFor', { name: askingFor.name }) }} needsPrompt executorId={askingFor.userId} onClose={() => setAskingFor(null)} />}
      {openId && <HandoffDetailDialog id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}

function Section({ title, description, children }: { title: ReactNode; description: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0 space-y-3">
      <div>
        <h2 className="text-sm font-semibold">{title}</h2>
        <p className="mt-0.5 text-small text-muted">{description}</p>
      </div>
      {children}
    </section>
  );
}

function shownTo(s: TeamSettings): string {
  if (s.visibility === 'org') return teamMessages.t('sharing.toOrg');
  if (s.visibility === 'selected') return teamMessages.t('sharing.toSelected');
  return '';
}

export function SharingBar() {
  const { t } = teamMessages.useT();
  const settings = useTeamSettings();
  const save = useSaveTeamSettings();
  const s = settings.data;
  if (!s) return null;
  const patch = (body: Parameters<typeof save.mutate>[0]) => save.mutate(body, { onError: (err) => toast.error(t('saveFailed'), { description: errorMessage(err) }) });
  const showLimits = (on: boolean) => patch({ visibility: on ? (s.selectedUserIds.length ? 'selected' : 'org') : 'nobody' });
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-y border-line py-2.5 text-sm" data-testid="team-sharing">
      <span className="text-xs font-medium text-subtle">{t('sharing.label')}</span>
      <span className="flex items-center gap-2">
        <Switch size="sm" checked={s.visibility !== 'nobody'} disabled={save.isPending} onChange={showLimits} label={t('sharing.show')} />
        <span className="text-muted">{t('sharing.show')}</span>
        {s.visibility !== 'nobody' && <span className="text-small text-subtle">{shownTo(s)}</span>}
      </span>
      <span className="flex items-center gap-2">
        <Switch size="sm" checked={s.acceptsRequests} disabled={save.isPending} onChange={(v) => patch({ acceptsRequests: v })} label={t('sharing.accept')} />
        <span className="text-muted">{t('sharing.accept')}</span>
      </span>
      <a href="/settings?tab=team" className="text-small text-link hover:underline sm:ml-auto">
        {t('sharing.more')}
      </a>
    </div>
  );
}

function RequestCard({ h, onOpen }: { h: Handoff; onOpen: () => void }) {
  const { t, rich } = teamMessages.useT();
  const decide = useDecideHandoff();
  const name = <span className="font-medium">{h.requesterName}</span>;
  const meta = [h.estimate || null, h.maxTurns ? t('request.max', { turns: t('turns', { count: h.maxTurns }) }) : null, t('request.expires', { when: when(h.expiresAt) })].filter(Boolean).join(' · ');
  const decline = () =>
    decide.mutate({ id: h.id, decision: 'reject' }, { onSuccess: () => toast.success(t('rejected')), onError: (err) => toast.error(t('decisionFailed'), { description: errorMessage(err) }) });
  return (
    <Card className="flex flex-wrap items-center gap-x-3 gap-y-2" data-testid="team-request">
      <Badge tone="waiting">{t('request.chip')}</Badge>
      <button type="button" onClick={onOpen} className="min-w-0 flex-1 basis-64 text-left text-sm hover:underline">
        {h.agentName ? rich('request.asksAgent', { name, agent: <span className="font-medium">{h.agentName}</span>, title: h.source.title }) : rich('request.asks', { name, title: h.source.title })}
        <span className="text-muted"> · {meta}</span>
      </button>
      <span className="ml-auto flex shrink-0 gap-2">
        <Button variant="secondary" loading={decide.isPending} onClick={decline}>
          {t('reject')}
        </Button>
        <Button variant="primary" onClick={onOpen}>
          {t('request.accept')}
        </Button>
      </span>
    </Card>
  );
}
