import { useState } from 'react';
import type { UpdateChannel } from '@/lib/update-channel';
import { platform } from '@/platform';
import { toast } from '@/ui';
import { settingsMessages } from '../settings.messages';

export function useUpdateCheck(channel: UpdateChannel) {
  const [checking, setChecking] = useState(false);
  const { t } = settingsMessages.useT();
  async function checkUpdate() {
    setChecking(true);
    try {
      const update = await platform.checkForUpdate(channel);
      if (!update) toast.success(t('app.upToDate'));
      else
        toast.info(t('app.available', { version: update.version }), {
          description: t('app.availableBody'),
          action: {
            label: t('app.install'),
            onClick: () => void update.install().catch((err: unknown) => toast.error(t('app.installFailed'), { description: err instanceof Error ? err.message : String(err) })),
          },
        });
    } catch (err) {
      toast.error(t('app.checkFailed'), { description: err instanceof Error ? err.message : String(err) });
    } finally {
      setChecking(false);
    }
  }
  return { checking, checkUpdate };
}
