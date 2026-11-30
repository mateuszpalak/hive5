import { Link } from '@tanstack/react-router';
import { Pin, Workflow, X, Zap } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { cn, toast } from '@/ui';
import { useChannelPins, useUnpin, type ChannelPinView } from './api';
import { marketplaceMessages } from '../messages';

const { t } = marketplaceMessages;

/** Where a pin leads: the workflow / automation in the org, else its marketplace page. */
export function pinHref(pin: ChannelPinView): { to: string; params: Record<string, string> } {
  if (pin.refId) return pin.kind === 'workflow' ? { to: '/workflows/$workflowId', params: { workflowId: pin.refId } } : { to: '/automations/$automationId', params: { automationId: pin.refId } };
  return { to: '/marketplace/item/$kind/$slug', params: { kind: pin.kind, slug: pin.slug } };
}

/**
 * Workflows and automations pinned in the channel header (from a channel template). Renders
 * nothing when the channel has no pins. Mount in the channel header:
 *
 *   <ChannelPins channelId={channel.id} canEdit={canWrite} />
 */
export function ChannelPins({ channelId, canEdit = false, className }: { channelId: Id; canEdit?: boolean; className?: string }) {
  const q = useChannelPins(channelId);
  const unpin = useUnpin(channelId);
  const pins = q.data?.pins ?? [];
  if (!pins.length) return null;
  return (
    <ul className={cn('flex min-w-0 items-center gap-1 overflow-x-auto scrollbar-thin', className)} aria-label={t('pinnedInTheChannel')}>
      <li className="shrink-0 text-muted" aria-hidden>
        <Pin className="size-3.5" />
      </li>
      {pins.map((pin) => {
        const Icon = pin.kind === 'workflow' ? Workflow : Zap;
        const href = pinHref(pin);
        return (
          <li key={pin.id} className="group flex shrink-0 items-center rounded-md border border-border bg-surface-2 text-xs">
            <Link
              to={href.to as never}
              params={href.params as never}
              className="flex items-center gap-1 px-2 py-0.5 hover:text-fg"
              title={pin.refId ? pin.label : t('notAvailableInTheOrganization', { label: pin.label })}
            >
              <Icon className="size-3.5 text-muted" />
              <span className={cn('max-w-40 truncate', !pin.refId && 'text-muted')}>{pin.label}</span>
            </Link>
            {canEdit && (
              <button
                type="button"
                className="hidden px-1 text-muted group-hover:block hover:text-danger focus-visible:block"
                aria-label={t('unpin', { label: pin.label })}
                onClick={() => unpin.mutate(pin.id, { onError: (err) => toast.error(t('couldNotUnpin'), { description: (err as Error).message }) })}
              >
                <X className="size-3" />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
