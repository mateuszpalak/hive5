import { Component, type ComponentType, type ErrorInfo, type ReactNode } from 'react';
import type { SettingsCardSlot } from '@/module-api';
import { useModulesOff } from '@/lib/org-modules';
import { moduleOf } from '../modules';
import { settingsCardsFor } from '../settings-cards';
import { DeviceNotificationsCard, NotificationKindsCard, NotificationSoundCard } from '../NotificationsSettings';
import { useSession } from '../session';
import { settingsMessages } from '../settings.messages';

function SlotCards({ slot, minOrder = -Infinity, maxOrder = Infinity }: { slot: SettingsCardSlot; minOrder?: number; maxOrder?: number }) {
  const { hasRole } = useSession();
  const off = useModulesOff();
  const cards = settingsCardsFor(slot).filter((c) => c.order >= minOrder && c.order < maxOrder && (!c.minRole || hasRole(c.minRole)) && !off.has(moduleOf(c) ?? ''));
  return (
    <>
      {cards.map(({ id, component: C }) => (
        <SettingsCardBoundary key={id} id={id}>
          <C />
        </SettingsCardBoundary>
      ))}
    </>
  );
}

export function withSlot(slot: SettingsCardSlot, Core: ComponentType): ComponentType {
  return function SlottedPanel() {
    return (
      <div className="space-y-5">
        <SlotCards slot={slot} maxOrder={0} />
        <Core />
        <SlotCards slot={slot} minOrder={0} />
      </div>
    );
  };
}

export function NotificationsPanel() {
  return (
    <div className="space-y-5">
      <NotificationKindsCard />
      <NotificationSoundCard />
      <SlotCards slot="notifications" maxOrder={1000} />
      <DeviceNotificationsCard />
      <SlotCards slot="notifications" minOrder={1000} />
    </div>
  );
}

export class SettingsCardBoundary extends Component<{ id: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[hive] settings card ${this.props.id} failed`, error, info.componentStack);
  }
  override render(): ReactNode {
    if (this.state.failed) return <p className="rounded-xl bg-fill px-4 py-3 text-sm text-muted">{settingsMessages.t('cardFailed')}</p>;
    return this.props.children;
  }
}
