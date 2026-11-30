import { platform } from '@/platform';
import { Card, CardHeader, cn, Switch, toast } from '@/ui';
import { useSession } from '../session';
import { availableItems, readStatusBar, resolveStatusBar, withItem, withVisible, type StatusBarSettings } from './settings';
import { statusBarMessages } from './messages';

/** Settings → App → "Status bar": the bar itself and each of its items. */
export function StatusBarSettingsCard() {
  const { settings, updateSettings } = useSession();
  const { t } = statusBarMessages.useT();
  const prefs = readStatusBar(settings);
  const { visible, items } = resolveStatusBar(prefs);
  const save = (next: StatusBarSettings) => void updateSettings({ statusBar: next }).catch((err: unknown) => toast.error(t('card.saveFailed'), { description: (err as Error).message }));
  const list = availableItems(platform.hostMetricsAvailable);
  return (
    <Card>
      <CardHeader title={t('card.title')} description={t('card.description')} />
      <ul className="divide-y divide-border">
        <li className="flex items-center gap-3 px-4 py-3">
          <span className="min-w-0 flex-1">
            <span id="status-bar-visible" className="block text-sm font-medium">
              {t('card.show')}
            </span>
          </span>
          <Switch checked={visible} onChange={(v) => save(withVisible(prefs, v))} label={t('card.show')} />
        </li>
        {list.map((it) => (
          <li key={it.id} className={cn('flex items-center gap-3 py-2.5 pr-4 pl-8', !visible && 'opacity-60')}>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{it.label}</span>
              <span className="block text-xs text-muted">{it.hint}</span>
            </span>
            <Switch checked={items[it.id]} disabled={!visible} onChange={(v) => save(withItem(prefs, it.id, v))} label={it.label} />
          </li>
        ))}
      </ul>
      {!platform.hostMetricsAvailable && <p className="border-t border-border px-4 py-3 text-xs text-muted">{t('card.hostOnlyDesktop')}</p>}
    </Card>
  );
}
