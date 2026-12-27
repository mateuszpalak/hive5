import type { ReactNode } from 'react';
import { Badge, Disclosure } from '@/ui';
import { profileMessages } from '../profile.messages';

const { t } = profileMessages;

export interface InspectorFoldProps {
  title: string;
  summary?: ReactNode;
  none?: boolean;
  failed?: boolean;
  help?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}

export function InspectorFold({ title, summary, none = false, failed = false, help, defaultOpen = false, children }: InspectorFoldProps) {
  const closedWord = failed ? <Badge tone="danger">{t('fold.failed')}</Badge> : none ? t('fold.none') : summary;
  return (
    <Disclosure title={title} trailing={closedWord} defaultOpen={defaultOpen} className="py-1.5">
      <div className="space-y-3">
        {help && <p className="text-small text-pretty text-muted">{help}</p>}
        {children}
      </div>
    </Disclosure>
  );
}
