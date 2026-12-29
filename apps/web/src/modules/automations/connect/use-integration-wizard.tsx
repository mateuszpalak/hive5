import { useState, type ReactNode } from 'react';
import { useModulesOff, useSession } from '@/shell';
import { IntegrationWizard } from './IntegrationWizard';
import { CONNECT_SLUGS, isConnectSlug, type ConnectSlug } from './services';

export function useIntegrationWizard(): { connectable: readonly ConnectSlug[]; canConnect: (slug: string) => slug is ConnectSlug; start: (slug: ConnectSlug) => void; wizard: ReactNode } {
  const admin = useSession().hasRole('admin');
  const off = useModulesOff();
  const [visit, setVisit] = useState<{ slug: ConnectSlug; open: boolean; number: number } | null>(null);
  const connectable = admin ? CONNECT_SLUGS.filter((slug) => !off.has(`integrations-${slug}`)) : [];
  return {
    connectable,
    canConnect: (slug): slug is ConnectSlug => isConnectSlug(slug) && connectable.includes(slug),
    start: (slug) => setVisit((before) => ({ slug, open: true, number: (before?.number ?? 0) + 1 })),
    wizard: visit && <IntegrationWizard key={visit.number} slug={visit.slug} open={visit.open} onClose={() => setVisit({ ...visit, open: false })} />,
  };
}
