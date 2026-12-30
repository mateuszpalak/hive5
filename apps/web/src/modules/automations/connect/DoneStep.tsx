import type { ReactNode } from 'react';
import { Settings2, Zap } from 'lucide-react';
import { Badge, ListGroup, ListRow, type BadgeTone } from '@/ui';
import { describeIntervalSeconds, TEMPLATES, timeAgo } from '../logic';
import { connectMessages } from './connect.messages';
import { CONNECT_SERVICES, type ConnectSlug } from './services';
import type { Connect } from './use-connect';

export type LeaveTo = (to: string, search: Record<string, string>) => void;

const TEMPLATE_OF = { github: 'review', sentry: 'sentry' } as const satisfies Record<ConnectSlug, keyof typeof TEMPLATES>;

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-x-3 gap-y-1 px-3 py-2 sm:flex-row">
      <dt className="w-28 shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 space-y-1 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function ConnectionFact({ connect }: { connect: Connect }) {
  const { t } = connectMessages.useT();
  const { slug, tested, isOn } = connect;
  const [tone, state]: [BadgeTone, string] = tested ? (tested.ok ? ['success', t('done.tested')] : ['warning', t('done.testFailed')]) : ['neutral', t('done.notTested')];
  return (
    <Fact label={t('done.connection')}>
      <p className="flex flex-wrap items-center gap-2">
        {!isOn && <Badge tone="neutral">{t('done.off')}</Badge>}
        <Badge tone={tone}>{state}</Badge>
        {tested && <span className="text-muted">{tested.message}</span>}
      </p>
      {isOn && tested?.ok && <p>{t('done.tools', { name: CONNECT_SERVICES[slug].name })}</p>}
    </Fact>
  );
}

function Missing({ children }: { children: ReactNode }) {
  const { t } = connectMessages.useT();
  return (
    <p className="flex flex-wrap items-center gap-2">
      <Badge tone="neutral">{t('done.notSet')}</Badge>
      <span className="text-muted">{children}</span>
    </p>
  );
}

export function hasEvents({ secretSaved, integration }: Connect): boolean {
  return secretSaved || integration.delivery?.polling.enabled === true;
}

function EventsFact({ connect }: { connect: Connect }) {
  const { t } = connectMessages.useT();
  const { slug, secretSaved, arrived, lastDelivery, integration } = connect;
  const polling = integration.delivery?.polling;
  return (
    <Fact label={t('step.events')}>
      {!hasEvents(connect) && <Missing>{t('done.noEvents', { name: CONNECT_SERVICES[slug].name })}</Missing>}
      {arrived ? <p>{t('done.webhookArrived', { ago: timeAgo(lastDelivery) })}</p> : secretSaved && <p>{t('done.webhookWaiting')}</p>}
      {polling?.enabled && <p>{t('done.polling', { interval: describeIntervalSeconds(polling.intervalSeconds) })}</p>}
    </Fact>
  );
}

export function DoneStep({ connect, onLeave }: { connect: Connect; onLeave: LeaveTo }) {
  const { t } = connectMessages.useT();
  const { slug, mapping } = connect;
  const { name } = CONNECT_SERVICES[slug];
  const template = TEMPLATES[TEMPLATE_OF[slug]];
  const assigned = slug === 'github' ? mapping.github.map((r) => `${r.repo} → ${r.projectName}`) : mapping.sentry.filter((r) => r.used).map((r) => `${r.sentryProject} → ${r.projectName}`);
  return (
    <div className="space-y-5">
      <dl className="divide-y divide-line rounded-lg border border-line text-sm">
        <ConnectionFact connect={connect} />
        <Fact label={t(`step.projects.${slug}`)}>{assigned.length ? assigned.map((text) => <p key={text}>{text}</p>) : <Missing>{t(`done.noProjects.${slug}`)}</Missing>}</Fact>
        <EventsFact connect={connect} />
      </dl>
      <section className="space-y-2" aria-label={t('done.next')}>
        <h4 className="text-sm font-semibold">{t('done.next')}</h4>
        <ListGroup>
          <ListRow
            leading={<Zap className="text-muted" aria-hidden />}
            title={template.title}
            description={hasEvents(connect) ? template.description : t('done.eventsFirst')}
            onClick={() => onLeave('/automations/new', { template: TEMPLATE_OF[slug] })}
          />
          <ListRow
            leading={<Settings2 className="text-muted" aria-hidden />}
            title={t('done.settings', { name })}
            description={t('done.settingsHint')}
            onClick={() => onLeave('/settings', { tab: 'automations-integrations', integration: slug })}
          />
        </ListGroup>
      </section>
    </div>
  );
}
