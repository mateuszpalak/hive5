import { useId, type ReactNode } from 'react';
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import { Badge, Button, Choice, CopyField, ExternalAnchor, Field, Input, Select, useCopy } from '@/ui';
import { describeIntervalSeconds, POLL_INTERVALS, timeAgo } from '../logic';
import { eventLabel } from '../trigger-events';
import { connectMessages } from './connect.messages';
import { EXTERNAL_LINK } from './ConnectionSteps';
import { CONNECT_SERVICES, GITHUB_WEBHOOK_EVENTS, isLocalAddress, newWebhookSecret, webhookPage, type ConnectSlug } from './services';
import type { Connect, EventsWay } from './use-connect';

const SENTRY_EVENTS = ['issue.created', 'issue.unresolved', 'issue.resolved', 'issue.assigned', 'event_alert.triggered'] as const;

function eventName(slug: ConnectSlug, event: string): string {
  const known = SENTRY_EVENTS.find((e) => e === event);
  return known ? connectMessages.t(`event.${known}`) : eventLabel(slug, event);
}

function Way({ way, connect, title, children, unavailable = false }: { way: EventsWay; connect: Connect; title: string; children: ReactNode; unavailable?: boolean }) {
  return (
    <Choice checked={connect.way === way} onChange={() => connect.setWay(way)} unavailable={unavailable} className="gap-1">
      <span className="text-sm font-medium">{title}</span>
      <span className="text-small text-pretty text-muted">{children}</span>
    </Choice>
  );
}

function SecretField({ connect }: { connect: Connect }) {
  const { t } = connectMessages.useT();
  const { slug, secret, secretSaved, secretTouched, setSecret, saveSecret, busy } = connect;
  const { copied, copy } = useCopy();
  const visible = slug === 'github';
  const pending = secret.trim() !== '';
  return (
    <div className="space-y-2">
      <Field
        label={t(`webhook.secretLabel.${slug}`)}
        help={visible ? (pending ? t('webhook.secretOnce') : t('webhook.secretNewHint')) : undefined}
        action={
          visible &&
          secretSaved &&
          !secretTouched && (
            <Button size="sm" variant="ghost" onClick={() => setSecret(newWebhookSecret())}>
              {t('webhook.secretNew')}
            </Button>
          )
        }
      >
        {(p) => (
          <div className="flex gap-2">
            <Input
              {...p}
              type={visible ? 'text' : 'password'}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={secretSaved ? t('webhook.secretKept') : ''}
              autoComplete="off"
              spellCheck={false}
              className="font-mono text-xs"
            />
            {visible && pending && (
              <Button
                variant="outline"
                size="icon"
                aria-label={t('webhook.copySecret')}
                onClick={() => {
                  setSecret(secret);
                  void copy(secret);
                }}
              >
                {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
              </Button>
            )}
          </div>
        )}
      </Field>
      <p className="text-sm text-pretty">{t(secretSaved && !pending ? `webhook.saved.${slug}` : `webhook.save.${slug}`)}</p>
      {(pending || !secretSaved) && (
        <Button variant="outline" loading={busy} disabled={!pending} onClick={() => void saveSecret()}>
          {t('webhook.saveSecret')}
        </Button>
      )}
    </div>
  );
}

function DeliveryState({ connect }: { connect: Connect }) {
  const { t } = connectMessages.useT();
  const { slug, arrived, secretSaved, lastDelivery, integration } = connect;
  const lastEvent = integration.delivery?.webhook.lastEvent;
  if (!arrived && !secretSaved) return null;
  return (
    <p role="status" className="flex flex-wrap items-center gap-2 text-sm">
      <Badge tone={arrived ? 'success' : 'neutral'}>{t(arrived ? 'webhook.arrived' : 'webhook.waiting')}</Badge>
      <span className="text-pretty text-muted">
        {arrived ? t('webhook.arrivedLast', { ago: timeAgo(lastDelivery), event: lastEvent ? eventName(slug, lastEvent) : '–' }) : t(`webhook.waitingHint.${slug}`)}
      </span>
    </p>
  );
}

function WebhookSetup({ connect }: { connect: Connect }) {
  const { t, rich } = connectMessages.useT();
  const { slug, integration, stored, mapping } = connect;
  const repo = mapping.github[0]?.repo ?? null;
  const page = webhookPage(slug, stored, repo);
  const link = page && (
    <ExternalAnchor href={page} className={EXTERNAL_LINK}>
      {slug === 'github' ? repo : t('webhook.linkSentry')}
      <ArrowUpRight className="size-3.5" aria-hidden />
    </ExternalAnchor>
  );
  return (
    <div className="space-y-4">
      <ol className="list-decimal space-y-4 pl-5 text-sm">
        <li>{link ? rich(`webhook.open.${slug}`, { link }) : t('webhook.openNoRepo')}</li>
        <li className="space-y-2">
          <p className="text-pretty">{t(`webhook.address.${slug}`)}</p>
          <CopyField text={integration.webhookUrl} label={t('webhook.address')} />
        </li>
        {slug === 'github' && <li className="text-pretty">{t('webhook.choose.github', { events: GITHUB_WEBHOOK_EVENTS.join(', ') })}</li>}
        <li className="space-y-2">
          <p>{t(`webhook.secret.${slug}`)}</p>
          <SecretField connect={connect} />
        </li>
      </ol>
      <DeliveryState connect={connect} />
    </div>
  );
}

function PollingSetup({ connect }: { connect: Connect }) {
  const { t } = connectMessages.useT();
  const { slug, integration, intervalSeconds, setIntervalSeconds, mapping } = connect;
  const brought = [...new Set((integration.delivery?.polling.pollers ?? []).flatMap((p) => p.events))];
  const missed = integration.webhookEvents.filter((e) => !brought.includes(e));
  const names = (events: string[]) => events.map((e) => eventName(slug, e)).join(', ');
  const intervals = POLL_INTERVALS.some((o) => o.seconds === intervalSeconds) ? POLL_INTERVALS : [{ seconds: intervalSeconds, label: describeIntervalSeconds(intervalSeconds) }, ...POLL_INTERVALS];
  const noRepository = slug === 'github' && mapping.github.length === 0 && !integration.settings['defaultRepo'];
  return (
    <div className="space-y-3 text-sm">
      {noRepository && (
        <p className="flex flex-wrap items-center gap-2">
          <Badge tone="warning">{t('done.notSet')}</Badge>
          {t('polling.noRepo')}
        </p>
      )}
      <Field label={t('polling.interval')} className="max-w-60">
        {(p) => (
          <Select {...p} value={String(intervalSeconds)} onChange={(e) => setIntervalSeconds(Number(e.target.value))}>
            {intervals.map((o) => (
              <option key={o.seconds} value={o.seconds}>
                {o.label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {brought.length > 0 && <p className="text-pretty">{t('polling.brings', { events: names(brought) })}</p>}
      {missed.length > 0 && <p className="text-pretty text-muted">{t('polling.misses', { events: names(missed) })}</p>}
      <p className="text-pretty text-muted">{t('polling.first')}</p>
    </div>
  );
}

export function EventsStep({ connect }: { connect: Connect }) {
  const { t } = connectMessages.useT();
  const heading = useId();
  const { slug, way, integration, secretSaved } = connect;
  const { name } = CONNECT_SERVICES[slug];
  const polling = integration.delivery?.polling;
  return (
    <div className="space-y-4">
      <div role="radiogroup" aria-labelledby={heading} className="grid gap-2 sm:grid-cols-2">
        <span id={heading} className="sr-only">
          {t('events.title')}
        </span>
        <Way way="webhook" connect={connect} title={t('events.webhook')}>
          {t('events.webhookWhen', { name })}
        </Way>
        <Way way="polling" connect={connect} title={t('events.polling')} unavailable={!polling?.supported}>
          {polling?.supported ? t('events.pollingWhen', { name }) : t('events.pollingUnsupported')}
        </Way>
      </div>
      {way === 'webhook' && isLocalAddress(integration.webhookUrl) && <p className="text-sm text-pretty text-muted">{t('events.local', { host: new URL(integration.webhookUrl).host, name })}</p>}
      {way === 'webhook' && polling?.enabled && <p className="text-sm text-pretty text-muted">{t('events.both')}</p>}
      {way === 'polling' && secretSaved && <p className="text-sm text-pretty text-muted">{t('events.webhookStays')}</p>}
      {way === 'webhook' ? <WebhookSetup connect={connect} /> : <PollingSetup connect={connect} />}
    </div>
  );
}
