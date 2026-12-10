import { Link } from '@tanstack/react-router';
import { Users } from 'lucide-react';
import { Button, CountBadge } from '@/ui';
import { useHandoffs } from './api';
import { teamMessages } from './messages';

export function TeamLimitsLink() {
  const { t } = teamMessages.useT();
  const incoming = useHandoffs('incoming');
  const pending = (incoming.data ?? []).filter((h) => h.status === 'pending').length;
  return (
    <Link to="/team">
      <Button size="sm" variant="ghost" icon={<Users className="size-4" />}>
        {t('teamLimits')}
        {pending > 0 && (
          <>
            <CountBadge count={pending} />
            <span className="sr-only">{t('link.pending', { count: pending })}</span>
          </>
        )}
      </Button>
    </Link>
  );
}
