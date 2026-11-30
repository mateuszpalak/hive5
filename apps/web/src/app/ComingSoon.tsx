import type { ReactNode } from 'react';
import { Hammer } from 'lucide-react';
import { EmptyState, PageHeader } from '@/ui';
import { shellMessages } from './messages';

/** Placeholder used by module stubs until the module is implemented. */
export function ComingSoon({ title, description, icon }: { title: string; description?: string; icon?: ReactNode }) {
  return (
    <div className="flex h-full flex-col">
      <PageHeader title={title} />
      <EmptyState className="flex-1" icon={icon ?? <Hammer />} title={shellMessages.t('comingSoon.title')} description={description ?? shellMessages.t('comingSoon.body')} />
    </div>
  );
}
