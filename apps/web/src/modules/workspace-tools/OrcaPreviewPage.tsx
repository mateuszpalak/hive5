import { PREVIEW_FEATURE_IDS } from '@hive/contracts';
import { useServerCapability } from '@/shell';
import { orcaMessages } from './orca.messages';
import { useOrcaSessions } from './orca';
import { toolSessionTexts, ToolSessionPage } from './ToolSessionPage';

const { t } = orcaMessages;

export function OrcaPreviewPage() {
  const devices = useOrcaSessions();
  const serverLive = useServerCapability('orca-live') === true;
  return (
    <ToolSessionPage
      tool="Orca"
      featureId={PREVIEW_FEATURE_IDS.orca}
      devices={devices}
      serverLive={serverLive}
      texts={toolSessionTexts(orcaMessages.tKey, t('readOnly'))}
      title={(session) => session.title ?? session.agent ?? t('session')}
      liveNote={t('live.billing')}
      liveTexts={{
        connecting: t('live.connecting'),
        hintControl: (agent) => t('live.hintControl', { agent }),
        size: t('live.size'),
        end: { exited: t('live.end.exited'), removed: t('live.end.removed'), lost: t('live.end.lost') },
      }}
      screen={{
        source: 'orca',
        testId: 'orca-screen',
        hint: (device) => (
          <>
            {serverLive && device.online ? `${t('preview.deviceOld', { device: device.deviceName })} ` : ''}
            {t('preview.answer')} {t('preview.billing')}
          </>
        ),
      }}
    />
  );
}
