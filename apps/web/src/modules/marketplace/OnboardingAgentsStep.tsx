import { useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { agentsResponseSchema, type AgentDetails, type CatalogItemView } from '@hive/contracts';
import { api, defineMessages, useSession, type OnboardingStepSlotProps } from '@/shell';
import { cn, Spinner, toast } from '@/ui';
import { useInstall, useItems } from './api';
import { ItemIcon } from './components';

/** D76: how many agents the onboarding offers to add at once. */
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

/** Toggle `slug` in the picked list, never past the limit. */
export function togglePick(picked: readonly string[], slug: string, max = ONBOARDING_MAX_AGENTS): string[] {
  if (picked.includes(slug)) return picked.filter((s) => s !== slug);
  return picked.length >= max ? [...picked] : [...picked, slug];
}

/**
 * The agent templates the step offers: installable ones the team has no agent from yet. PLQ-629: an agent
 * made from the template in the "New agent" dialog does not install the marketplace package, so `installed`
 * alone offered it again and installing it made a second copy (`code-reviewer-2`).
 */
export function offeredTemplates(items: readonly CatalogItemView[], agents: readonly Pick<AgentDetails, 'slug' | 'sourceSlug'>[]): CatalogItemView[] {
  const taken = new Set(agents.flatMap((a) => [a.slug, a.sourceSlug ?? '']));
  return items.filter((i) => i.kind === 'agent' && !i.installed && i.installable && !taken.has(i.slug));
}

/**
 * D76: the onboarding's "Hire your first agents" step (slot `onboarding.agents`): the agent templates
 * of the catalog as plush bee cards; pick up to three and they are installed for the org (D74: members
 * install too). Installed ones are left out.
 */
export function OnboardingAgentsStep({ formId, onStatus, next }: OnboardingStepSlotProps) {
  const { t } = messages.useT();
  const { org } = useSession();
  const items = useItems('agent');
  // same cache key as the agents module's list, so a created agent shows up here too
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
        toast.error(t('failed', { name }), { description: (err as Error).message });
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
          <ul className="grid gap-2 sm:grid-cols-2">
            {offered.map((item) => {
              const on = picked.includes(item.slug);
              const full = !on && count >= ONBOARDING_MAX_AGENTS;
              return (
                <li key={item.slug}>
                  <button
                    type="button"
                    aria-pressed={on}
                    disabled={busy}
                    aria-disabled={full || undefined}
                    title={full ? t('limit', { max: ONBOARDING_MAX_AGENTS }) : undefined}
                    onClick={() => !full && setPicked((p) => togglePick(p, item.slug))}
                    className={cn(
                      'relative flex h-full w-full items-start gap-3 rounded-xl border bg-surface p-3 text-left transition-[border-color,background-color,opacity] duration-(--motion-fast) outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.995] motion-reduce:transition-none motion-reduce:active:scale-100',
                      on ? 'border-accent ring-1 ring-accent' : 'border-border',
                      full && 'opacity-55 hover:bg-surface',
                    )}
                  >
                    <ItemIcon kind="agent" icon={item.icon} slug={item.slug} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium text-fg">{item.name}</span>
                      <span className="line-clamp-2 text-xs text-pretty text-muted">{item.description}</span>
                    </span>
                    <span
                      aria-hidden
                      className={cn('mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border transition-colors', on ? 'border-accent bg-accent text-accent-fg' : 'border-border-strong')}
                    >
                      {on && <Check className="size-3" strokeWidth={3} />}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-muted tabular-nums" aria-live="polite">
            {t('picked', { count, max: ONBOARDING_MAX_AGENTS })}
          </p>
        </>
      )}
    </form>
  );
}
