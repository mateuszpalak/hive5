import type { ReactNode } from 'react';
import { NavTabs, cn, type NavTabItem } from '@/ui';
import { SECTIONS } from './components';
import { knowledgeMessages } from './messages';
import type { KnowledgeSection } from './views';

const { t } = knowledgeMessages;

export type TabPageSection = Exclude<KnowledgeSection, 'docs'>;

const COLUMN: Readonly<Record<TabPageSection, string>> = {
  memory: 'max-w-[760px]',
  rules: 'max-w-[860px]',
  mcp: 'max-w-[1040px]',
  code: 'max-w-[1060px]',
};

export function KnowledgeTabPage({ section, title, description, aside, children }: { section: TabPageSection; title: ReactNode; description?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  const items: NavTabItem<KnowledgeSection>[] = SECTIONS.map((s) => ({ id: s.id, label: s.label, icon: s.icon, to: s.to }));
  return (
    <div className="flex h-full flex-col">
      <NavTabs<KnowledgeSection> label={t('knowledge')} value={section} items={items} className="shrink-0 pt-3 md:hidden" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="px-4 py-5 sm:px-10 sm:py-7 xl:px-12">
          <div data-knowledge-column className={cn('mx-auto flex w-full flex-col gap-[18px]', COLUMN[section])}>
            <header>
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="min-w-0 flex-1 text-lg font-semibold tracking-tight text-ink sm:text-[22px] sm:leading-[30px]">{title}</h1>
                {aside}
              </div>
              {description && <p className="mt-0.5 text-sm text-pretty text-muted">{description}</p>}
            </header>
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

export function TabSection({ title, description, actions, children, label }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; label?: string }) {
  return (
    <section aria-label={label}>
      <div className="flex flex-wrap items-center gap-2 border-b border-line pb-2">
        <h2 className="min-w-0 flex-1 text-sm font-semibold text-ink">{title}</h2>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {description && <p className="py-1.5 text-small text-muted">{description}</p>}
      {children}
    </section>
  );
}

export function TabBox({ title, description, actions, children, className }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('overflow-hidden rounded-xl border border-line-strong', className)}>
      <div className="flex flex-wrap items-center gap-2.5 border-b border-line bg-panel px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-ink">{title}</h2>
          {description && <p className="mt-0.5 text-small text-pretty text-muted">{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}
