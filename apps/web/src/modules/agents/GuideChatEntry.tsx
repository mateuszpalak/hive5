import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Compass } from 'lucide-react';
import { EmptyState, Spinner } from '@/ui';
import { openGuideDm } from './guide-dm';
import { agentsMessages } from './messages';

export function GuideChatEntry({ open = openGuideDm }: { open?: () => Promise<string | null> }) {
  const navigate = useNavigate();
  const [missing, setMissing] = useState(false);
  const { t } = agentsMessages.useT();
  useEffect(() => {
    let gone = false;
    open()
      .catch(() => null)
      .then((id) => {
        if (gone) return;
        if (id) void navigate({ to: '/chat/$channelId', params: { channelId: id }, replace: true });
        else setMissing(true);
      });
    return () => {
      gone = true;
    };
  }, [navigate, open]);
  if (missing) return <EmptyState icon={<Compass />} title={t('guideChat.missing')} description={t('guideChat.missingBody')} />;
  return (
    <div className="grid h-full place-items-center">
      <Spinner className="size-6 text-muted" />
    </div>
  );
}
