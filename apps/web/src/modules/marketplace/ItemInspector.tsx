import { Link } from '@tanstack/react-router';
import { Trash2 } from 'lucide-react';
import { useOrgMembers } from '@/shell';
import { Button, Select, Switch, toast } from '@/ui';
import { usePatchInstallation } from './api';
import { AppSettingsNote } from './AppSettingsNote';
import { builtinMessages } from './builtin.messages';
import { formatDate } from './lib';
import { canConfigureInstallation, canInstallMarketplaceItem, canManageInstallation, canUpdateInstallation, isAdminOnlyItem, isPermanentItem, useMarketplaceActor } from './permissions';
import type { CatalogItemDetail, InstallationView } from './types';
import { itemPageMessages } from './item-form.messages';
import { marketplaceMessages } from './messages';
import { errorMessage } from '@hive/contracts';

const { t: tr } = marketplaceMessages;

export interface ItemAccess {
  canInstall: boolean;
  canUpdate: boolean;
  canManage: boolean;
  canConfigure: boolean;
}

export function useItemAccess(item: CatalogItemDetail): ItemAccess {
  const actor = useMarketplaceActor();
  const installed = item.installed;
  return {
    canInstall: canInstallMarketplaceItem(actor.role, item),
    canUpdate: !!installed && canUpdateInstallation(actor, installed),
    canManage: !!installed && canManageInstallation(actor, installed),
    canConfigure: !!installed && canConfigureInstallation(actor, installed),
  };
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <h2 className="mb-2 text-xs font-medium text-subtle">{children}</h2>;
}

function InstalledBy({ installed }: { installed: InstallationView }) {
  const members = useOrgMembers();
  const { t } = itemPageMessages.useT();
  const member = members.data?.members.find((m) => m.userId === installed.installedBy);
  const who = member ? member.user.name || member.user.email : t('someone');
  return <span className="block text-small text-muted">{t('installedBy', { name: who, date: formatDate(installed.installedAt) })}</span>;
}

function InstalledRow({ item, installed, canManage }: { item: CatalogItemDetail; installed: InstallationView; canManage: boolean }) {
  const patch = usePatchInstallation();
  return (
    <div className="flex items-center gap-2.5">
      <span className="min-w-0 flex-1 leading-snug">
        <span className="block">{tr('installedVersion', { version: installed.version })}</span>
        <InstalledBy installed={installed} />
        {!installed.explicit && <span className="block text-small text-muted">{tr('asADependencyOfAnother')}</span>}
      </span>
      {canManage && (
        <span className="flex items-center gap-2 text-small">
          {tr('on')}
          <Switch
            size="sm"
            checked={installed.enabled}
            label={tr('on')}
            disabled={patch.isPending}
            onChange={(enabled) => patch.mutate({ kind: item.kind, slug: item.slug, enabled }, { onError: (err) => toast.error(tr('couldNotChange'), { description: errorMessage(err) }) })}
          />
        </span>
      )}
    </div>
  );
}

function accessNote(item: CatalogItemDetail, access: ItemAccess): string | null {
  if (item.installed) {
    if (access.canManage) return null;
    if (isPermanentItem(item)) return builtinMessages.t('note');
    return isAdminOnlyItem(item) ? tr('itemManagedByAdmins') : tr('managedByInstallerOrAdmin');
  }
  if (access.canInstall) return null;
  return item.kind === 'provider' ? tr('providersAreInstalledByAdmins') : tr('itemManagedByAdmins');
}

export function ItemInspector({
  item,
  access,
  isAdmin,
  onVersion,
  onUninstall,
}: {
  item: CatalogItemDetail;
  access: ItemAccess;
  isAdmin: boolean;
  onVersion: (v: string | undefined) => void;
  onUninstall: () => void;
}) {
  const installed = item.installed;
  const note = accessNote(item, access);
  return (
    <div className="flex flex-col gap-3.5">
      <div>
        <SectionLabel>{itemPageMessages.t('versionLabel')}</SectionLabel>
        <Select id="mk-version" aria-label={tr('version')} value={item.version} onChange={(e) => onVersion(e.target.value === item.latestVersion ? undefined : e.target.value)}>
          {item.versions.map((v) => (
            <option key={v} value={v}>
              {v}
              {v === item.latestVersion ? tr('latestSuffix') : ''}
              {v === installed?.version ? ` · ${tr('installed3')}` : ''}
            </option>
          ))}
        </Select>
      </div>
      {installed && <InstalledRow item={item} installed={installed} canManage={access.canManage} />}
      {access.canManage && (
        <div>
          <Button size="sm" variant="ghost" className="-ml-2 text-danger" icon={<Trash2 className="size-3.5" />} onClick={onUninstall}>
            {tr('uninstall')}
          </Button>
        </div>
      )}
      {installed && item.kind === 'app' && <AppSettingsNote slug={item.slug} name={item.name} isAdmin={isAdmin} />}
      {note && <p className="border-t border-line pt-3 text-small text-muted">{note}</p>}
      {item.dependents.length > 0 && (
        <div className="border-t border-line pt-3">
          <SectionLabel>{tr('usedByInstalled')}</SectionLabel>
          <ul>
            {item.dependents.map((d) => (
              <li key={`${d.kind}:${d.slug}`} className="flex h-7 items-center gap-2">
                <Link to="/marketplace/item/$kind/$slug" params={{ kind: d.kind, slug: d.slug }} className="min-w-0 flex-1 truncate font-mono text-small text-ink hover:underline">
                  {d.slug}
                </Link>
                <span className="font-mono text-xs text-subtle">{d.version}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
