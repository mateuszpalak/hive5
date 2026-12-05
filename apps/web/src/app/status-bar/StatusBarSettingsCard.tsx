import { platform } from '@/platform';
import { ListGroup, ListSection, SettingRow, Switch, toast } from '@/ui';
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
    <ListSection title={t('card.title')} description={t('card.description')}>
      <ListGroup aria-label={t('card.title')}>
        <SettingRow title={t('card.show')} control={<Switch checked={visible} onChange={(v) => save(withVisible(prefs, v))} label={t('card.show')} />} />
        {list.map((it) => (
          // the items are sub-options of "Show the status bar": indented under it
          <SettingRow
            key={it.id}
            className="pl-8"
            dimmed={!visible}
            title={it.label}
            description={it.hint}
            control={<Switch checked={items[it.id]} disabled={!visible} onChange={(v) => save(withItem(prefs, it.id, v))} label={it.label} />}
          />
        ))}
      </ListGroup>
      {!platform.hostMetricsAvailable && <p className="text-xs text-muted">{t('card.hostOnlyDesktop')}</p>}
    </ListSection>
  );
}
