import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { afterMotion, Badge, cn, Disclosure } from '@/ui';
import { FoldTitle } from './FoldTitle';
import { formMessages } from './form.messages';

const { t: tr } = formMessages;

export const MAIN_SECTIONS = ['identity', 'personality', 'instructions', 'model', 'skills', 'apps'] as const;
export const ADVANCED_SECTIONS = ['network', 'knowledge', 'review', 'guards'] as const;
export type AdvancedSection = (typeof ADVANCED_SECTIONS)[number];
export type AgentFormSection = (typeof MAIN_SECTIONS)[number] | AdvancedSection | 'advanced';
export const AGENT_FORM_SECTIONS: readonly AgentFormSection[] = [...MAIN_SECTIONS, ...ADVANCED_SECTIONS, 'advanced'];

export const sectionAnchor = (section: AgentFormSection) => `agent-form-${section}`;

const isInFold = (section: AgentFormSection) => section === 'advanced' || ADVANCED_SECTIONS.some((s) => s === section);

interface FormFold {
  open: boolean;
  setOpen: (open: boolean) => void;
  picked: AgentFormSection | null;
  goTo: (section: AgentFormSection) => void;
}

const FormFoldContext = createContext<FormFold | null>(null);

export function useFormFold(): FormFold {
  const fold = use(FormFoldContext);
  if (!fold) throw new Error('The agent form needs FormWithIndex around it');
  return fold;
}

const scrollToSection = (section: AgentFormSection) => document.getElementById(sectionAnchor(section))?.scrollIntoView({ block: 'start' });

const MANUAL_SCROLL_EVENTS = ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const;

function useFormFoldState(): FormFold {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<{ section: AgentFormSection } | null>(null);
  useEffect(() => {
    if (!target) return;
    scrollToSection(target.section);
    return afterMotion(document.getElementById(sectionAnchor('advanced')), () => scrollToSection(target.section));
  }, [target]);
  useEffect(() => {
    if (!target) return;
    const release = (e: Event) => {
      const pressesMenu = e.type !== 'wheel' && e.target instanceof Element && e.target.closest('nav');
      if (!pressesMenu) setTarget(null);
    };
    for (const type of MANUAL_SCROLL_EVENTS) window.addEventListener(type, release, { passive: true });
    return () => {
      for (const type of MANUAL_SCROLL_EVENTS) window.removeEventListener(type, release);
    };
  }, [target]);
  const goTo = useCallback((section: AgentFormSection) => {
    if (isInFold(section)) setOpen(true);
    setTarget({ section });
  }, []);
  const picked = target?.section ?? null;
  return useMemo(() => ({ open, setOpen, picked, goTo }), [open, picked, goTo]);
}

export function useSectionFromHash(): void {
  const { goTo } = useFormFold();
  const hash = useRouterState({ select: (s) => s.location.hash });
  useEffect(() => {
    const section = AGENT_FORM_SECTIONS.find((s) => sectionAnchor(s) === hash);
    if (section) goTo(section);
  }, [hash, goTo]);
}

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

export function AdvancedPart({ section, title, description, error, children }: { section: AdvancedSection; title?: string; description?: string; error?: string | undefined; children: ReactNode }) {
  return (
    <section id={sectionAnchor(section)} className="scroll-mt-4 space-y-3 border-t border-line pt-4 first:border-t-0 first:pt-0">
      {title && (
        <div>
          <h4 className="text-sm font-medium">{title}</h4>
          {description && <p className="text-xs text-muted">{description}</p>}
        </div>
      )}
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      {children}
    </section>
  );
}

export function AdvancedFold({ changed, failed, children }: { changed: string[]; failed: boolean; children: ReactNode }) {
  const { open, setOpen } = useFormFold();
  return (
    <div id={sectionAnchor('advanced')} className="scroll-mt-4">
      <Disclosure
        title={<FoldTitle title={tr('section.advanced')} changed={open ? [] : changed} />}
        trailing={failed && <Badge tone="danger">{tr('advanced.failed')}</Badge>}
        open={open}
        onOpenChange={setOpen}
      >
        <div className="space-y-5 pt-2">{children}</div>
      </Disclosure>
    </div>
  );
}

function useVisibleSection(foldOpen: boolean): AgentFormSection {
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
  }, [foldOpen]);
  return active;
}

function IndexEntry({ section, active }: { section: AgentFormSection; active: boolean }) {
  const { goTo } = useFormFold();
  return (
    <button
      type="button"
      aria-current={active ? 'location' : undefined}
      onClick={() => goTo(section)}
      className={cn(
        'flex min-h-control-md items-center rounded-sm px-2 text-left text-sm text-muted transition-colors hover:bg-selected hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-[current]:bg-selected aria-[current]:text-ink',
        ADVANCED_SECTIONS.some((s) => s === section) && 'pl-5',
      )}
    >
      {tr(`section.${section}`)}
    </button>
  );
}

const INDEX_ORDER: readonly AgentFormSection[] = [...MAIN_SECTIONS, 'advanced', ...ADVANCED_SECTIONS];

function FormSectionIndex() {
  const { open, picked } = useFormFold();
  const visible = useVisibleSection(open);
  const active = picked ?? visible;
  return (
    <nav aria-label={tr('index.label')} className="sticky top-6 hidden w-44 shrink-0 flex-col gap-px self-start lg:flex">
      {INDEX_ORDER.map((s) => (
        <IndexEntry key={s} section={s} active={active === s} />
      ))}
    </nav>
  );
}

export function FormWithIndex({ children, className }: { children: ReactNode; className?: string }) {
  const fold = useFormFoldState();
  return (
    <FormFoldContext value={fold}>
      <div className={cn('mx-auto flex w-full max-w-5xl gap-10 px-4 pt-4 sm:px-6 sm:pt-6', className)}>
        <FormSectionIndex />
        <div className="min-w-0 max-w-3xl flex-1">{children}</div>
      </div>
    </FormFoldContext>
  );
}
