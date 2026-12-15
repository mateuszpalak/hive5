import { PREVIEW_FEATURE_IDS, type LocalSession } from '@hive/contracts';
import { useServerCapability } from '@/shell';
import { sessionName, useLocalSessions } from './herdr-live';
import { herdrMessages } from './herdr.messages';
import { toolSessionTexts, ToolSessionPage } from './ToolSessionPage';

const { t } = herdrMessages;

export function attachCommand(s: Pick<LocalSession, 'workspace' | 'herdrSession' | 'paneId'>): string {
  const session = (s.workspace as string | undefined) ?? s.herdrSession ?? 'default';
  if (session === 'hc') return `hc attach ${s.paneId}`;
  if (session.startsWith('hc-')) return `HC_SESSION=${session.slice(3)} hc attach ${s.paneId}`;
  return `herdr ${session === 'default' ? '' : `--session ${session} `}agent attach ${s.paneId}`;
}

export function HerdrLivePage() {
  const devices = useLocalSessions();
  const serverLive = useServerCapability('herdr-live') !== false;
  return (
    <ToolSessionPage
      tool="herdr"
      featureId={PREVIEW_FEATURE_IDS.herdr}
      devices={devices}
      serverLive={serverLive}
      texts={toolSessionTexts(herdrMessages.tKey, t('previewOnly'))}
      title={sessionName}
      screen={{
        hint: (device, session) => (
          <>
            {serverLive ? t('preview.deviceOld', { device: device.deviceName }) : t('preview.serverOld')} {t('preview.answer')} <code className="font-mono">{attachCommand(session)}</code>
          </>
        ),
      }}
    />
  );
}
