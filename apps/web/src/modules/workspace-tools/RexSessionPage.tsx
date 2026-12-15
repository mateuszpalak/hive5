import { PREVIEW_FEATURE_IDS } from '@hive/contracts';
import { rexMessages } from './rex.messages';
import { useRexSessions } from './rex';
import { toolSessionTexts, ToolSessionPage } from './ToolSessionPage';

const { t } = rexMessages;

export function RexSessionPage() {
  const devices = useRexSessions();
  return (
    <ToolSessionPage
      tool="Rex"
      featureId={PREVIEW_FEATURE_IDS.rex}
      devices={devices}
      serverLive
      texts={toolSessionTexts(rexMessages.tKey, t('previewOnly'))}
      title={(session) => session.title ?? session.agent ?? t('session')}
      note={t('preview.billing')}
      liveTexts={{
        connecting: t('live.connecting'),
        hintControl: (agent) => t('live.control', { agent }),
        size: t('live.size'),
        end: { exited: t('end.exited'), removed: t('end.removed'), lost: t('end.lost') },
      }}
      screen={{
        source: 'rex',
        testId: 'rex-screen',
        hint: (device) => (
          <>
            {device.online ? `${t('preview.deviceOld', { device: device.deviceName })} ` : ''}
            {t('preview.answer')}
          </>
        ),
      }}
    />
  );
}
