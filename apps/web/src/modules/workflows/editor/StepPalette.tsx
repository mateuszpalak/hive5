import type { WorkflowNodeKind } from '@hive/contracts';
import { cn } from '@/ui';
import { NODE_KIND_META, PALETTE } from '../meta';
import { workflowsMessages } from '../messages';

const { t: tr } = workflowsMessages;

interface StepPaletteProps {
  decideSupported: boolean;
  onAdd: (kind: WorkflowNodeKind) => void;
  className?: string;
}

function StepButtons({ decideSupported, onAdd, panel }: Omit<StepPaletteProps, 'className'> & { panel: boolean }) {
  return PALETTE.filter((kind) => kind !== 'decision' || decideSupported).map((kind) => {
    const meta = NODE_KIND_META[kind];
    const Icon = meta.icon;
    return (
      <button
        key={kind}
        type="button"
        onClick={() => onAdd(kind)}
        title={meta.description}
        className={cn(
          'flex h-control-lg shrink-0 items-center gap-2.5 rounded-md border border-line bg-bg px-2.5 text-left text-sm text-ink transition-colors hover:border-line-strong hover:bg-selected focus-visible:outline-2 focus-visible:outline-honey motion-reduce:transition-none',
          panel ? 'w-full' : 'md:w-full',
        )}
      >
        <Icon className="size-3.5 shrink-0 text-muted" aria-hidden />
        <span className="truncate whitespace-nowrap">{meta.label}</span>
      </button>
    );
  });
}

export function StepPalette({ decideSupported, onAdd, className }: StepPaletteProps) {
  return (
    <div
      aria-label={tr('addStep')}
      role="group"
      className={cn(
        'flex shrink-0 gap-1.5 overflow-x-auto border-b border-line bg-panel px-3 py-2 scrollbar-thin md:w-52 md:flex-col md:gap-1 md:overflow-y-auto md:border-r md:border-b-0 md:px-2 md:py-2.5',
        className,
      )}
    >
      <p className="hidden px-1.5 pb-1.5 text-sm font-semibold text-ink md:block">{tr('addStep')}</p>
      <StepButtons decideSupported={decideSupported} onAdd={onAdd} panel={false} />
      <p className="hidden px-1.5 pt-2 text-xs text-pretty text-muted md:block">{tr('selectANodeAndThe')}</p>
    </div>
  );
}

export function PanelStepPalette({ decideSupported, onAdd }: Omit<StepPaletteProps, 'className'>) {
  return (
    <section aria-label={tr('addStep')}>
      <h3 className="px-2 pb-1.5 text-xs font-medium text-subtle">{tr('addStep')}</h3>
      <div role="group" aria-label={tr('addStep')} className="flex flex-col gap-1">
        <StepButtons decideSupported={decideSupported} onAdd={onAdd} panel />
      </div>
      <p className="px-2 pt-2 text-xs text-pretty text-muted">{tr('selectANodeAndThe')}</p>
    </section>
  );
}
