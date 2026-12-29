import { useEffect, useId, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Collapse, cn } from '@/ui';
import { sectionComponent, sectionValueHook } from './core-sections';
import { SettingsHeaderSlot } from './header-actions';
import type { SettingsPanelInfo, SettingsSectionInfo } from './panels';
import { SectionValue } from './SectionValue';
import { ScopeBadge } from './SettingsHeading';
import { SettingsCardBoundary } from './SlotCards';

export function SettingsSections({ panel, target, visit }: { panel: SettingsPanelInfo; target: string | null; visit: string }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set([target ?? panel.sections[0]!.id]));
  const [seen, setSeen] = useState(visit);
  if (visit !== seen) {
    setSeen(visit);
    if (target && !open.has(target)) setOpen(new Set([...open, target]));
  }
  const toggle = (id: string) => {
    const next = new Set(open);
    if (!next.delete(id)) next.add(id);
    setOpen(next);
  };
  return (
    <div className="divide-y divide-line border-y border-line">
      {panel.sections.map((section) => (
        <FoldableSection
          key={section.id}
          section={section}
          open={open.has(section.id)}
          showScope={panel.scope === null}
          scrollFor={section.id === target ? visit : null}
          onToggle={() => toggle(section.id)}
        />
      ))}
    </div>
  );
}

function FoldableSection({ section, open, showScope, scrollFor, onToggle }: { section: SettingsSectionInfo; open: boolean; showScope: boolean; scrollFor: string | null; onToggle: () => void }) {
  const root = useRef<HTMLElement>(null);
  const [actionSlot, setActionSlot] = useState<HTMLElement | null>(null);
  const id = useId();
  const Body = sectionComponent(section);
  useEffect(() => {
    if (scrollFor !== null) root.current?.scrollIntoView?.({ block: 'start' });
  }, [scrollFor]);
  return (
    <section ref={root} aria-labelledby={`${id}-label`} data-settings-section={section.id} data-open={open || undefined} className="scroll-mt-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
        <h2 className="min-w-0 flex-1 basis-40">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={`${id}-body`}
            onClick={onToggle}
            className="group flex min-h-12 w-full items-center gap-2 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronRight
              aria-hidden
              className={cn('size-4 shrink-0 text-subtle transition-transform duration-(--motion-layout) ease-layout group-hover:text-ink motion-reduce:transition-none', open && 'rotate-90')}
            />
            <span className="min-w-0 flex-1">
              <span id={`${id}-label`} className="block truncate text-sm font-semibold text-ink">
                {section.label}
              </span>
              <span className="block min-h-4 truncate text-xs font-normal text-muted first-letter:uppercase" data-settings-value={!open || undefined}>
                {open || !sectionValueHook(section) ? section.hint : <SectionValue section={section} />}
              </span>
            </span>
          </button>
        </h2>
        <div className="flex shrink-0 flex-wrap items-center gap-2 pl-6 empty:hidden sm:pl-0">
          <div ref={setActionSlot} data-settings-header-actions className="flex flex-wrap items-center gap-2 empty:hidden" />
          {showScope && <ScopeBadge scope={section.scope} />}
        </div>
      </div>
      <Collapse id={`${id}-body`} open={open} className="min-w-0">
        <div className="pt-1 pb-5">
          <SettingsHeaderSlot value={actionSlot}>
            <SettingsCardBoundary id={section.id}>
              <Body />
            </SettingsCardBoundary>
          </SettingsHeaderSlot>
        </div>
      </Collapse>
    </section>
  );
}
