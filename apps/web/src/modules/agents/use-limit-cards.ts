import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { chatChannelsResponseSchema, type LimitPause } from '@hive/contracts';
import { api, useSession } from '@/shell';

export function useCanDecidePause(pause: Pick<LimitPause, 'actingUserId' | 'payerId'>): boolean {
  const { user, hasRole } = useSession();
  return pause.actingUserId === user.id || pause.payerId === user.id || hasRole('admin');
}

export function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

export function useChainChannels() {
  const { org } = useSession();
  return useQuery({
    queryKey: ['chat', 'channels', org.id, 'autonomy'],
    queryFn: async () => (await api.get('/api/chat/channels', chatChannelsResponseSchema)).channels.filter((c) => c.kind === 'public' || c.kind === 'private'),
    staleTime: 60_000,
  });
}
