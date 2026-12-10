import type { WorkflowNodeKind } from '@hive/contracts';
import { cn } from '@/ui';
import { NODE_KIND_META, PALETTE } from '../meta';
import { workflowsMessages } from '../messages';

const { t: tr } = workflowsMessages;

export function StepPalette({ decideSupported, onAdd }: { decideSupported: boolean; onAdd: (kind: WorkflowNodeKind) => void }) {
  return (
    <div className="flex shrink-0 gap-1.5 overflow-x-auto border-b border-border-faint px-3 py-2 scrollbar-thin md:w-44 md:flex-col md:gap-0.5 md:overflow-y-auto md:border-r md:border-b-0 md:p-2">
      <p className="hidden px-2 pt-1 pb-1.5 text-xs font-medium text-muted md:block">{tr('addStep')}</p>
      {PALETTE.filter((kind) => kind !== 'decision' || decideSupported).map((kind) => {
        const meta = NODE_KIND_META[kind];
        const Icon = meta.icon;
        return (
          <button
            key={kind}
            type="button"
            onClick={() => onAdd(kind)}
            title={meta.description}
            className="flex h-control-md shrink-0 items-center gap-2 rounded-lg border border-border px-2 text-left text-sm text-fg transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring md:w-full md:border-transparent"
          >
            <span className={cn('grid size-5 shrink-0 place-items-center rounded-md [&>svg]:size-3', meta.chip)}>
              <Icon />
            </span>
            <span className="truncate whitespace-nowrap">{meta.label}</span>
          </button>
        );
      })}
      <p className="hidden px-2 pt-3 text-xs text-pretty text-subtle md:block">{tr('selectANodeAndThe')}</p>
    </div>
  );
}
