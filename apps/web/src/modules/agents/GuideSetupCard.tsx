import { useId, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Circle, Compass } from 'lucide-react';
import { isGuideAgent, orgSetupResponseSchema, type OrgSetupStep } from '@hive/contracts';
import { api, CreateProjectDialog, defineMessages, matchesMedia, useSession, type AgentDmSlotProps } from '@/shell';
import { Button, cn, ListRow } from '@/ui';
import { useAgents } from './api';
import { openNewAgent } from './team-templates';

export const guideMessages = defineMessages(
  'agents.guide',
  {
    label: 'Hive5 setup',
    title: 'Finish setting up Hive5',
    count: { one: '{count} step left', other: '{count} steps left' },
    cannotAnswer: 'I can answer once you have an online device and a connected AI account. Until then, these steps get you there.',
    'step.project': 'Create a project',
    'step.project.hint': 'Agents and tasks work inside a project.',
    'step.device': 'Add a device',
    'step.device.hint': 'Agents run on your computer or your server.',
    'step.device_online': 'Bring a device online',
    'step.device_online.hint': 'Open the Hive5 desktop app on one of your devices.',
    'step.ai_provider': 'Install Claude',
    'step.ai_provider.hint': 'An admin installs the AI provider in the Marketplace.',
    'step.ai_provider.member': 'Ask an admin to install Claude in the Marketplace.',
    'step.ai_account': 'Connect your AI account',
    'step.ai_account.hint': 'Your runs use your own Claude account.',
    'step.agents': 'Add agents',
    'step.agents.hint': 'Pick templates or a ready team.',
    'step.team': 'Invite people',
    'step.team.hint': 'Agents are shared by the whole team.',
    open: 'Open',
    'palette.ask': 'Ask the Guide',
    'palette.askKeywords': 'help how setup question',
  },
  {
    label: 'Konfiguracja Hive5',
    title: 'Dokończ konfigurację Hive5',
    count: { one: 'Został {count} krok', few: 'Zostały {count} kroki', many: 'Zostało {count} kroków', other: 'Zostało {count} kroku' },
    cannotAnswer: 'Odpowiem, gdy będziesz mieć urządzenie online i połączone konto AI. Do tego czasu te kroki Cię tam doprowadzą.',
    'step.project': 'Utwórz projekt',
    'step.project.hint': 'Agenty i zadania działają w ramach projektu.',
    'step.device': 'Dodaj urządzenie',
    'step.device.hint': 'Agenty działają na Twoim komputerze albo serwerze.',
    'step.device_online': 'Włącz urządzenie',
    'step.device_online.hint': 'Otwórz aplikację Hive5 na jednym ze swoich urządzeń.',
    'step.ai_provider': 'Zainstaluj Claude',
    'step.ai_provider.hint': 'Administrator instaluje dostawcę AI w Marketplace.',
    'step.ai_provider.member': 'Poproś administratora o instalację Claude w Marketplace.',
    'step.ai_account': 'Połącz konto AI',
    'step.ai_account.hint': 'Twoje uruchomienia korzystają z Twojego konta Claude.',
    'step.agents': 'Dodaj agenty',
    'step.agents.hint': 'Wybierz szablony albo gotowy zespół.',
    'step.team': 'Zaproś ludzi',
    'step.team.hint': 'Agenty są wspólne dla całego zespołu.',
    open: 'Otwórz',
    'palette.ask': 'Zapytaj Przewodnika',
    'palette.askKeywords': 'pomoc jak konfiguracja pytanie przewodnik',
  },
);

const { t } = guideMessages;

export const ORG_SETUP_KEY = ['agents', 'org-setup'] as const;

const BLOCKS_ANSWERS: readonly OrgSetupStep[] = ['device', 'device_online', 'ai_provider', 'ai_account'];

export function GuideSetupSlot({ agentId }: AgentDmSlotProps) {
  const agents = useAgents();
  const agent = agents.data?.find((a) => a.id === agentId);
  if (!agent || !isGuideAgent(agent)) return null;
  return <GuideSetupCard />;
}

function GuideSetupCard() {
  const { org, hasRole } = useSession();
  const navigate = useNavigate();
  const listId = useId();
  const [collapsed, setCollapsed] = useState(() => matchesMedia('(max-width: 639px)'));
  const [creatingProject, setCreatingProject] = useState(false);
  const setup = useQuery({
    queryKey: [...ORG_SETUP_KEY, org.id],
    queryFn: async () => (await api.get('/api/agents/setup-status', orgSetupResponseSchema)).status,
  });
  const missing = setup.data?.missing ?? [];
  const admin = hasRole('admin');
  const settings = (tab: string) => void navigate({ to: '/settings', search: { tab } as never });
  const actions: Partial<Record<OrgSetupStep, () => void>> = {
    project: () => setCreatingProject(true),
    device: () => settings('devices'),
    device_online: () => settings('devices'),
    ai_account: () => settings('ai-accounts'),
    agents: () => openNewAgent(),
    ...(admin ? { ai_provider: () => void navigate({ to: '/marketplace/item/$kind/$slug', params: { kind: 'provider', slug: 'claude' } }), team: () => settings('org') } : {}),
  };
  const blocked = missing.some((s) => BLOCKS_ANSWERS.includes(s));

  return (
    <>
      {missing.length > 0 && (
        <section aria-label={t('label')} className="@container card-quiet shrink-0">
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-controls={listId}
            onClick={() => setCollapsed((c) => !c)}
            className="flex w-full min-w-0 items-center gap-3 rounded-lg py-2.5 pr-3 pl-3 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <span className="card-quiet-icon" aria-hidden>
              <Compass />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">{t('title')}</span>
              <span className="block text-xs text-muted tabular-nums">{t('count', { count: missing.length })}</span>
            </span>
            <ChevronDown className={cn('size-4 shrink-0 text-muted transition-transform duration-200 ease-out motion-reduce:transition-none', !collapsed && 'rotate-180')} aria-hidden />
          </button>
          {!collapsed && (
            <div id={listId} className="border-t border-border-faint p-1.5">
              {blocked && <p className="px-2 pt-1 pb-2 text-xs text-pretty text-muted">{t('cannotAnswer')}</p>}
              <ul role="list" className="grid grid-cols-1 gap-x-2 @xl:grid-cols-2">
                {missing.map((step) => {
                  const action = actions[step];
                  const hint = step === 'ai_provider' && !admin ? t('step.ai_provider.member') : t(`step.${step}.hint`);
                  return (
                    <ListRow
                      key={step}
                      className="min-h-0 rounded-lg px-2 py-1.5 hover:bg-hover"
                      leading={<Circle className="text-subtle" aria-hidden />}
                      title={t(`step.${step}`)}
                      description={<span title={hint}>{hint}</span>}
                      actionsVisible
                      actions={
                        action ? (
                          <Button size="sm" variant="outline" onClick={action} aria-label={`${t('open')}: ${t(`step.${step}`)}`}>
                            {t('open')}
                          </Button>
                        ) : undefined
                      }
                    />
                  );
                })}
              </ul>
            </div>
          )}
        </section>
      )}
      <CreateProjectDialog open={creatingProject} onClose={() => setCreatingProject(false)} />
    </>
  );
}
