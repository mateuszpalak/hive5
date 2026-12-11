import { Link } from '@tanstack/react-router';
import { ArrowUpRight, Blocks, Settings2 } from 'lucide-react';
import { useModuleEnabled } from '@/shell';
import { appSettingsMessages } from './app-settings.messages';

const { t } = appSettingsMessages;

type ModuleSettingsTab = { tab: string; module: string };

const MODULE_SETTINGS_TAB_OF_APP: Readonly<Record<string, ModuleSettingsTab>> = { tailscale: { tab: 'tailscale', module: 'tailscale' } };
const INTEGRATIONS_TAB = 'automations-integrations';
const MODULES_TAB = 'modules';
const LINK_CLASS = 'inline-flex items-center gap-1.5 text-sm font-medium text-link hover:text-link-hover hover:underline';

export function AppSettingsNote({ slug, name, isAdmin }: { slug: string; name: string; isAdmin: boolean }) {
  const ownTab = MODULE_SETTINGS_TAB_OF_APP[slug];
  const moduleOn = useModuleEnabled(ownTab?.module ?? '');
  if (!isAdmin) return <p className="text-xs text-muted">{t('credentialsByAdmin')}</p>;
  if (ownTab && !moduleOn) {
    return (
      <Link to="/settings" search={{ tab: MODULES_TAB } as never} className={LINK_CLASS}>
        <Blocks className="size-3.5" aria-hidden />
        {t('moduleOff', { name })}
        <ArrowUpRight className="size-3.5" aria-hidden />
      </Link>
    );
  }
  return (
    <Link to="/settings" search={{ tab: ownTab?.tab ?? INTEGRATIONS_TAB } as never} className={LINK_CLASS}>
      <Settings2 className="size-3.5" aria-hidden />
      {ownTab ? t('inOwnTab', { name }) : t('inIntegrations')}
      <ArrowUpRight className="size-3.5" aria-hidden />
    </Link>
  );
}
