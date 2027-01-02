import { Plus } from 'lucide-react';
import { cn } from '@/ui';
import { TEMPLATES, type TemplateId } from './logic';
import { openNewAutomation } from './new-automation';

const TEMPLATE_IDS = Object.keys(TEMPLATES) as TemplateId[];

export function TemplateCards({ className }: { className?: string }) {
  return (
    <ul className={cn('grid gap-1.5', className)}>
      {TEMPLATE_IDS.map((id) => {
        const template = TEMPLATES[id];
        return (
          <li key={id}>
            <button
              type="button"
              onClick={() => openNewAutomation(id)}
              className="group flex w-full gap-2 rounded-md border border-dashed border-line-strong px-2.5 py-2 text-left leading-snug transition-colors hover:bg-selected focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
            >
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-ink">{template.title}</span>
                <span className="block text-small text-muted">{template.description}</span>
              </span>
              <Plus className="mt-0.5 size-3.5 shrink-0 text-subtle group-hover:text-ink" aria-hidden />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
