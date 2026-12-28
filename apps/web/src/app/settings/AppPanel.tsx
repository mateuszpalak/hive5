import { useId, useState } from 'react';
import { Download } from 'lucide-react';
import { parseUpdateChannel, UPDATE_CHANNEL_LABEL, UPDATE_CHANNELS, useUpdateChannel } from '@/lib/update-channel';
import { platform } from '@/platform';
import { Button, ListGroup, ListSection, Select, SettingRow } from '@/ui';
import { FirstRunPage } from '../FirstRunPage';
import { StatusBarSettingsCard } from '../status-bar/StatusBarSettingsCard';
import { settingsMessages } from '../settings.messages';
import { useUpdateCheck } from './use-update-check';
import { GuideCompanionCard } from './GuideCompanionCard';

export function AppPanel() {
  const [changing, setChanging] = useState(false);
  const [channel, setChannel] = useUpdateChannel();
  const { checking, checkUpdate } = useUpdateCheck(channel);
  const channelId = useId();
  const updatesInApp = platform.kind === 'desktop' && platform.updateMethod === 'inApp';
  const { t } = settingsMessages.useT();
  if (changing) return <FirstRunPage initial={platform.serverUrl()} onCancel={() => setChanging(false)} onDone={() => window.location.reload()} />;
  return (
    <div className="space-y-5">
      <ListSection
        title={t('app.title')}
        description={platform.isNative ? t('app.descriptionNative') : t('app.descriptionWeb')}
        actions={
          updatesInApp && (
            <Button variant="outline" icon={<Download className="size-4" />} loading={checking} onClick={checkUpdate}>
              {t('app.check')}
            </Button>
          )
        }
      >
        {platform.isNative ? (
          <ListGroup>
            <SettingRow
              title={t('app.server')}
              description={<span className="break-all">{platform.serverUrl()}</span>}
              control={
                <Button variant="outline" onClick={() => setChanging(true)}>
                  {t('app.changeServer')}
                </Button>
              }
            />
            {platform.updateMethod === 'pacman' && <SettingRow title={t('app.updates')} description={t('app.updatesPacman')} />}
            {updatesInApp && (
              <SettingRow
                title={<label htmlFor={channelId}>{t('app.channel')}</label>}
                description={t('app.channelBody')}
                control={
                  <Select id={channelId} value={channel} onChange={(e) => setChannel(parseUpdateChannel(e.target.value))} className="w-40">
                    {UPDATE_CHANNELS.map((c) => (
                      <option key={c} value={c}>
                        {UPDATE_CHANNEL_LABEL[c]}
                      </option>
                    ))}
                  </Select>
                }
              />
            )}
          </ListGroup>
        ) : (
          <p className="rounded-xl bg-fill px-4 py-3 text-sm text-pretty text-muted">{t('app.installDesktop')}</p>
        )}
      </ListSection>
      {platform.companion.available && <GuideCompanionCard />}
      <StatusBarSettingsCard />
    </div>
  );
}
