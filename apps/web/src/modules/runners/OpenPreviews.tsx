import { Link, useNavigate } from '@tanstack/react-router';
import { MonitorPlay, X } from 'lucide-react';
import type { DevicePreview } from '@hive/contracts';
import { formatTime, TopBarButton, type ShellTopBarSlotProps } from '@/shell';
import { Button, ListSection, Menu } from '@/ui';
import { useMyOpenPreviews, useSwitchPreview } from './previews';
import { previewMessages } from './previews.messages';
import { ClosePreviewButton } from './RunPreview';

export function OpenPreviews() {
  const { t } = previewMessages.useT();
  const { data: previews } = useMyOpenPreviews();
  if (!previews?.length) return null;
  return (
    <ListSection title={t('mine.title')} description={t('mine.description')}>
      <ul role="list" data-list-group className="divide-y divide-line">
        {previews.map((p) => (
          <li key={p.runId} className="flex flex-wrap items-center gap-3 p-4">
            <p className="min-w-0 flex-1 text-sm">{t('mine.on', { device: p.deviceName, time: formatTime(p.closesAt) })}</p>
            <Link to="/agents/runs/$runId" params={{ runId: p.runId }} className="text-xs font-medium text-link hover:underline">
              {t('mine.run')}
            </Link>
            <ClosePreviewButton runId={p.runId} label={t('mine.closeOn', { device: p.deviceName })} />
          </li>
        ))}
      </ul>
    </ListSection>
  );
}

export function OpenPreviewsIndicator({ variant }: ShellTopBarSlotProps) {
  const { data: previews } = useMyOpenPreviews();
  return previews?.length ? <IndicatorMenu previews={previews} variant={variant} /> : null;
}

function IndicatorMenu({ previews, variant }: { previews: DevicePreview[] } & ShellTopBarSlotProps) {
  const { t } = previewMessages.useT();
  const navigate = useNavigate();
  const change = useSwitchPreview();
  const label = t('mine.indicator', { count: previews.length });
  const items = previews.flatMap((p) => [
    { label: t('mine.closeOn', { device: p.deviceName }), icon: <X />, onSelect: () => change.mutate({ runId: p.runId, open: false }) },
    { label: t('mine.run'), icon: <MonitorPlay />, onSelect: () => void navigate({ to: '/agents/runs/$runId', params: { runId: p.runId } }) },
  ]);
  return (
    <Menu
      align="end"
      items={items}
      trigger={(props) =>
        variant === 'bar' ? (
          <TopBarButton {...props} aria-label={label} title={label}>
            <MonitorPlay className="text-done" />
          </TopBarButton>
        ) : (
          <Button {...props} variant="ghost" size="icon" aria-label={label}>
            <MonitorPlay className="size-5 text-done" />
          </Button>
        )
      }
    />
  );
}
