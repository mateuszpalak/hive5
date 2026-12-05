import { RefreshCw, Webhook } from 'lucide-react';
import { Badge, Button, Select, Switch, cn, toast } from '@/ui';
import { usePollIntegrationNow, useSetPolling } from './api';
import { DELIVERY_LABEL, POLL_INTERVALS, describeIntervalSeconds, describePoller, deliveryTone, timeAgo } from './logic';
import type { IntegrationDelivery, IntegrationSummary } from './types';
import { automationsMessages } from './messages';

const { t } = automationsMessages;

/** "Webhook / Odpytywanie" status chip of an integration (header of the card). */
export function DeliveryBadge({ delivery }: { delivery: IntegrationDelivery | undefined }) {
  if (!delivery) return null;
  return (
    <Badge tone={deliveryTone(delivery.mode)} title={t('howIntegrationEventsReachHive5')}>
      {DELIVERY_LABEL[delivery.mode]}
    </Badge>
  );
}

/**
 * How events reach Hive5: the webhook (needs a public URL) and/or polling (Hive5 asks the app
 * periodically; works on a private network, e.g. Tailscale). Admin controls for polling.
 */
export function DeliveryPanel({ integration: i, canEdit }: { integration: IntegrationSummary; canEdit: boolean }) {
  const setPolling = useSetPolling();
  const pollNow = usePollIntegrationNow();
  const d = i.delivery;
  if (!d) return null;
  const p = d.polling;
  const intervals = POLL_INTERVALS.some((o) => o.seconds === p.intervalSeconds)
    ? POLL_INTERVALS
    : [...POLL_INTERVALS, { seconds: p.intervalSeconds, label: describeIntervalSeconds(p.intervalSeconds) }];
  const change = (enabled: boolean, intervalSeconds = p.intervalSeconds) =>
    setPolling.mutate(
      { slug: i.slug, enabled, intervalSeconds },
      {
        onSuccess: () => toast.success(enabled ? t('pollingOn', { name: i.name, interval: describeIntervalSeconds(intervalSeconds) }) : t('pollingTurnedOff', { name: i.name })),
        onError: (err) => toast.error(t('couldNotChangePolling'), { description: (err as Error).message }),
      },
    );
  return (
    <section className="space-y-3 rounded-lg border border-border-faint bg-surface p-3" aria-label={t('eventDelivery')}>
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex-1 text-sm font-medium">{t('eventDelivery')}</p>
        <DeliveryBadge delivery={d} />
      </div>
      <div className="flex items-start gap-2 text-xs text-muted">
        <Webhook className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span>
          {t('webhook')}{' '}
          {d.webhook.lastAt
            ? t('lastEvent', { timeAgo: timeAgo(d.webhook.lastAt), value: d.webhook.lastEvent ? ` (${d.webhook.lastEvent})` : '' })
            : d.webhook.configured
              ? t('setUpNothingHasArrived')
              : t('notSetUpNeedsA')}
        </span>
      </div>
      {!p.supported ? (
        <p className="text-xs text-muted">{t('thisAppVersionDoesNot')}</p>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <RefreshCw className={cn('size-3.5 text-muted', pollNow.isPending && 'animate-spin')} aria-hidden />
            <span className="flex-1 text-sm">{t('pollingNoPublicAddress')}</span>
            {canEdit && (
              <Switch checked={p.enabled} disabled={setPolling.isPending || !i.configured} label={p.enabled ? t('turnPollingOff') : t('turnPollingOn')} onChange={(enabled) => change(enabled)} />
            )}
          </div>
          {canEdit && (
            <div className="flex flex-wrap items-center gap-2">
              <Select
                aria-label={t('pollingInterval')}
                className="w-auto"
                value={String(p.intervalSeconds)}
                disabled={setPolling.isPending}
                onChange={(e) => change(p.enabled, Number(e.target.value))}
              >
                {intervals.map((o) => (
                  <option key={o.seconds} value={o.seconds}>
                    {o.label}
                  </option>
                ))}
              </Select>
              {p.enabled && (
                <Button
                  size="sm"
                  variant="outline"
                  loading={pollNow.isPending}
                  onClick={() =>
                    pollNow.mutate(i.slug, {
                      onSuccess: (r) => {
                        const fired = r.results.reduce((n, x) => n + x.fired, 0);
                        const error = r.results.find((x) => x.error)?.error;
                        if (error) toast.error(t('pollingFailed'), { description: error });
                        else toast.success(fired ? t('newEvents', { fired }) : t('noNewEvents'));
                      },
                      onError: (err) => toast.error(t('pollingFailed'), { description: (err as Error).message }),
                    })
                  }
                >
                  {t('checkNow')}
                </Button>
              )}
            </div>
          )}
          {!i.configured && canEdit && <p className="text-xs text-muted">{t('saveTheConnectionSettingsFirst')}</p>}
          <ul className="space-y-1">
            {p.pollers.map((poller) => (
              <li key={poller.id} className={cn('text-xs', poller.lastError ? 'text-danger' : 'text-muted')}>
                <span className="font-medium text-fg">{poller.description}</span>: {describePoller(poller)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
