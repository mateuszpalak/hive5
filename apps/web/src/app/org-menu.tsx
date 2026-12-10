import { Building2, Check } from 'lucide-react';
import type { OrgWithRole } from '@hive/contracts';
import type { MenuItem } from '@/ui';
import { shellMessages } from './messages';

/**
 * PLQ-632: the organization part of a menu (the account menu and the top bar's org picker). With
 * one organization it is just its name; with more, every org is an item and the current one has a
 * check. Choosing the current org again does nothing.
 */
export function orgMenuItems(orgs: readonly OrgWithRole[], current: OrgWithRole, setOrg: (orgId: string) => void): MenuItem[] {
  const { t } = shellMessages;
  if (orgs.length <= 1) {
    return [
      {
        type: 'label',
        label: (
          <span className="block min-w-0">
            <span className="block">{t('account.org')}</span>
            <span data-testid="current-org" className="block max-w-56 truncate text-sm font-medium text-fg">
              {current.name}
            </span>
          </span>
        ),
      },
    ];
  }
  return [
    { type: 'label', label: t('sidebar.orgs') },
    ...orgs.map<MenuItem>((o) => ({
      label: <span className="block max-w-56 truncate">{o.name}</span>,
      icon: o.id === current.id ? <Check /> : <Building2 />,
      onSelect: () => {
        if (o.id !== current.id) setOrg(o.id);
      },
    })),
  ];
}
