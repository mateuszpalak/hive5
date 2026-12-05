import { useEffect, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Download, Sparkles } from 'lucide-react';
import { api, defineMessages, useSession, type OnboardingStepSlotProps } from '@/shell';
import { Button, ListEmpty, Spinner, toast } from '@/ui';
import { agentKeys, useProviders, useProviderStatus } from './api';
import { ProviderSection } from './AiAccountsPanel';

const messages = defineMessages(
  'agents.onboarding',
  {
    install: 'Install Claude',
    installFailed: 'Could not install Claude',
    noneAdmin: 'Claude is not installed in your organization yet. Install it to connect your account.',
    noneMember: 'An admin has not installed Claude yet. You can connect your account later in Settings → AI accounts.',
  },
  {
    install: 'Zainstaluj Claude',
    installFailed: 'Nie udało się zainstalować Claude',
    noneAdmin: 'Claude nie jest jeszcze zainstalowany w Twojej organizacji. Zainstaluj go, żeby połączyć konto.',
    noneMember: 'Administrator nie zainstalował jeszcze Claude. Konto połączysz później w Ustawieniach → Konta AI.',
  },
);

/**
 * D76: the onboarding's "Connect your Claude account" step (slot `onboarding.ai`): the same provider
 * section as Settings → AI accounts (the login on this person's devices under D60, or the server
 * login), with Claude first. An admin installs Claude here when the org has not yet.
 */
export function OnboardingAiStep({ formId, onStatus, next }: OnboardingStepSlotProps) {
  const { t } = messages.useT();
  const { hasRole } = useSession();
  const qc = useQueryClient();
  const providers = useProviders();
  const claude = providers.data?.find((p) => p.id === 'claude' && p.available) ?? null;
  const installed = claude && claude.installed !== false;
  const status = useProviderStatus('claude', Boolean(installed));
  const connected = status.data?.connected === true;
  const [installing, setInstalling] = useState(false);
  useEffect(() => onStatus({ ready: connected }), [connected, onStatus]);

  const install = async () => {
    setInstalling(true);
    try {
      await api.post('/api/marketplace/installations', { kind: 'provider', slug: 'claude' });
      await qc.invalidateQueries({ queryKey: agentKeys.providers });
    } catch (err) {
      toast.error(t('installFailed'), { description: (err as Error).message });
    } finally {
      setInstalling(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (connected) next();
  };

  return (
    <form id={formId} onSubmit={submit}>
      {providers.isLoading ? (
        <div className="grid place-items-center py-10">
          <Spinner className="size-6" />
        </div>
      ) : claude && installed ? (
        <ProviderSection provider={claude} />
      ) : (
        <ListEmpty
          icon={<Sparkles />}
          action={
            hasRole('admin') && (
              <Button variant="primary" icon={<Download className="size-4" />} loading={installing} onClick={() => void install()}>
                {t('install')}
              </Button>
            )
          }
        >
          {hasRole('admin') ? t('noneAdmin') : t('noneMember')}
        </ListEmpty>
      )}
    </form>
  );
}
