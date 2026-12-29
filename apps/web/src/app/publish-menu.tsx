import { useState, type ReactNode } from 'react';
import { Store } from 'lucide-react';
import type { PublishButtonProps } from '@/module-api';
import { useModuleEnabled } from '@/lib/org-modules';
import type { MenuItem } from '@/ui';
import { shellMessages } from './messages';
import { PublishDialog } from './module-provided';

export function usePublishMenu({ disabledReason, ...target }: PublishButtonProps): { items: MenuItem[]; dialog: ReactNode } {
  const [open, setOpen] = useState(false);
  const available = useModuleEnabled('marketplace');
  if (!available) return { items: [], dialog: null };
  const label = shellMessages.t('publish');
  return {
    items: [
      {
        icon: <Store />,
        label: disabledReason ? (
          <>
            {label}
            <span className="block text-xs text-muted">{disabledReason}</span>
          </>
        ) : (
          label
        ),
        disabled: Boolean(disabledReason),
        onSelect: () => setOpen(true),
      },
    ],
    dialog: open ? <PublishDialog {...target} onClose={() => setOpen(false)} /> : null,
  };
}
