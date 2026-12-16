import { useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { agentsResponseSchema, type AgentDetails, type CatalogItemView, errorMessage } from '@hive/contracts';
import { api, defineMessages, useSession, type OnboardingStepSlotProps } from '@/shell';
import { Choice, cn, Spinner, toast } from '@/ui';
import { useInstall, useItems } from './api';
import { ItemIcon } from './components';

export const ONBOARDING_MAX_AGENTS = 3;

const messages = defineMessages(
  'marketplace.onboarding',
  {
    add: { one: 'Add {count} agent', other: 'Add {count} agents' },
    picked: '{count} of {max} picked',
    limit: 'Up to {max} agents for now. Add more from the Marketplace later.',
    failed: 'Could not add {name}',
    none: 'No agent templates are available on this server.',
  },
  {
    add: { one: 'Dodaj {count} agenta', few: 'Dodaj {count} agenty', many: 'Dodaj {count} agentów', other: 'Dodaj {count} agenta' },
    picked: 'Wybrano {count} z {max}',
    limit: 'Na razie do {max} agentów. Kolejne dodasz później z Marketplace.',
    failed: 'Nie udało się dodać: {name}',
    none: 'Na tym serwerze nie ma szablonów agentów.',
  },
);

export function togglePick(picked: readonly string[], slug: string, max = ONBOARDING_MAX_AGENTS): string[] {
  if (picked.includes(slug)) return picked.filter((s) => s !== slug);
  return picked.length >= max ? [...picked] : [...picked, slug];
}

export function offeredTemplates(items: readonly CatalogItemView[], agents: readonly Pick<AgentDetails, 'slug' | 'sourceSlug'>[]): CatalogItemView[] {
  const taken = new Set(agents.flatMap((a) => [a.slug, a.sourceSlug ?? '']));
  return items.filter((i) => i.kind === 'agent' && !i.installed && i.installable && !taken.has(i.slug));
}

export function OnboardingAgentsStep({ formId, onStatus, next }: OnboardingStepSlotProps) {
  const { t } = messages.useT();
  const { org } = useSession();
  const items = useItems('agent');
  const agents = useQuery({ queryKey: ['agents', 'list', org.id], queryFn: async () => (await api.get('/api/agents', agentsResponseSchema)).agents });
  const install = useInstall();
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const offered = offeredTemplates(items.data ?? [], agents.data ?? []);
  const count = picked.length;
  useEffect(() => onStatus({ ready: count > 0, done: false, busy, ...(count > 0 ? { label: t('add', { count }) } : {}) }), [count, busy, onStatus, t]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (count === 0 || busy) return;
    setBusy(true);
    let added = 0;
    for (const slug of picked) {
      try {
        await install.mutateAsync({ kind: 'agent', slug });
        added += 1;
      } catch (err) {
        const name = offered.find((i) => i.slug === slug)?.name ?? slug;
        toast.error(t('failed', { name }), { description: errorMessage(err) });
      }
    }
    setBusy(false);
    if (added > 0) {
      next();
    }
  };

  if (items.isLoading || agents.isLoading) {
    return (
      <div className="grid place-items-center py-10">
        <Spinner className="size-6" />
      </div>
    );
  }
  return (
    <form id={formId} onSubmit={(e) => void submit(e)} className="space-y-3">
      {offered.length === 0 ? (
        <p className="rounded-xl bg-fill px-4 py-6 text-center text-sm text-muted">{t('none')}</p>
      ) : (
        <>
          <ul className="grid gap-3 sm:grid-cols-3">
            {offered.map((item) => {
              const on = picked.includes(item.slug);
              const full = !on && count >= ONBOARDING_MAX_AGENTS;
              return (
                <li key={item.slug}>
                  <Choice
                    multiple
                    checked={on}
                    unavailable={full}
                    disabled={busy}
                    title={full ? t('limit', { max: ONBOARDING_MAX_AGENTS }) : undefined}
                    onChange={() => setPicked((p) => togglePick(p, item.slug))}
                    className="h-full focus-visible:ring-2 focus-visible:ring-honey focus-visible:outline-none"
                  >
                    <span className="flex w-full items-center gap-2.5">
                      <ItemIcon kind="agent" icon={item.icon} slug={item.slug} size="sm" />
                      <span className="min-w-0 flex-1 truncate font-semibold">{item.name}</span>
                      <span
                        aria-hidden
                        className={cn('grid size-4.5 shrink-0 place-items-center rounded-[5px] border-[1.5px] transition-colors', on ? 'border-honey bg-honey text-on-honey' : 'border-line-strong')}
                      >
                        {on && <Check className="size-3" strokeWidth={3} />}
                      </span>
                    </span>
                    <span className="line-clamp-2 text-pretty text-muted">{item.description}</span>
                  </Choice>
                </li>
              );
            })}
          </ul>
          <p className="text-center text-muted tabular-nums" aria-live="polite">
            {t('picked', { count, max: ONBOARDING_MAX_AGENTS })}
          </p>
        </>
      )}
    </form>
  );
}
