import { useEffect, useState, type ReactNode } from 'react';
import { cn } from '@/ui';
import { formMessages } from './form.messages';

const { t: tr } = formMessages;

export const AGENT_FORM_SECTIONS = ['identity', 'personality', 'instructions', 'model', 'review', 'guards', 'skills', 'apps'] as const;
export type AgentFormSection = (typeof AGENT_FORM_SECTIONS)[number];

export const sectionAnchor = (section: AgentFormSection) => `agent-form-${section}`;

export function FormSection({ section, title, description, children }: { section: AgentFormSection; title: string; description?: string | undefined; children: ReactNode }) {
  const id = sectionAnchor(section);
  return (
    <section id={id} className="scroll-mt-4 space-y-4 border-b border-line pb-6 last:border-b-0">
      <div>
        <h2 id={`${id}-title`} className="text-[15px] leading-6 font-semibold">
          {title}
        </h2>
        {description && <p className="text-small text-muted">{description}</p>}
      </div>
      {children}
    </section>
  );
}

function useVisibleSection(): AgentFormSection {
  const [active, setActive] = useState<AgentFormSection>('identity');
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const seen = new Map<string, boolean>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.id, e.isIntersecting);
        const first = AGENT_FORM_SECTIONS.find((s) => seen.get(sectionAnchor(s)));
        if (first) setActive(first);
      },
      { rootMargin: '0px 0px -60% 0px' },
    );
    for (const s of AGENT_FORM_SECTIONS) {
      const el = document.getElementById(sectionAnchor(s));
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, []);
  return active;
}

export function FormSectionIndex() {
  const active = useVisibleSection();
  return (
    <nav aria-label={tr('index.label')} className="sticky top-6 hidden w-44 shrink-0 flex-col gap-px self-start lg:flex">
      {AGENT_FORM_SECTIONS.map((s) => (
        <button
          key={s}
          type="button"
          aria-current={active === s ? 'location' : undefined}
          onClick={() => document.getElementById(sectionAnchor(s))?.scrollIntoView({ block: 'start' })}
          className="flex min-h-control-md items-center rounded-sm px-2 text-left text-sm text-muted transition-colors hover:bg-selected hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-[current]:bg-selected aria-[current]:text-ink"
        >
          {tr(`section.${s}`)}
        </button>
      ))}
    </nav>
  );
}

export function FormWithIndex({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('mx-auto flex w-full max-w-5xl gap-10 px-4 pt-4 sm:px-6 sm:pt-6', className)}>
      <FormSectionIndex />
      <div className="min-w-0 max-w-3xl flex-1">{children}</div>
    </div>
  );
}
