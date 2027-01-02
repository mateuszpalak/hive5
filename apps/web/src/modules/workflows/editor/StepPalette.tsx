import type { WorkflowNodeKind } from '@hive/contracts';
import { NODE_KIND_META, PALETTE } from '../meta';
import { workflowsMessages } from '../messages';

const { t: tr } = workflowsMessages;

interface StepPaletteProps {
  onAdd: (kind: WorkflowNodeKind) => void;
}

function StepButtons({ onAdd }: StepPaletteProps) {
  return PALETTE.map((kind) => {
    const meta = NODE_KIND_META[kind];
    const Icon = meta.icon;
    return (
      <button
        key={kind}
        type="button"
        onClick={() => onAdd(kind)}
        title={meta.description}
        className="flex h-control-lg shrink-0 items-center gap-2.5 rounded-md border border-line bg-bg px-2.5 text-left text-sm text-ink transition-colors hover:border-line-strong hover:bg-selected focus-visible:outline-2 focus-visible:outline-honey motion-reduce:transition-none md:w-full"
      >
        <Icon className="size-3.5 shrink-0 text-muted" aria-hidden />
        <span className="truncate whitespace-nowrap">{meta.label}</span>
      </button>
    );
  });
}

export function StepPalette({ onAdd }: StepPaletteProps) {
  return (
    <div
      aria-label={tr('addStep')}
      role="group"
      className="flex shrink-0 gap-1.5 overflow-x-auto border-b border-line bg-panel px-3 py-2 scrollbar-thin md:w-52 md:flex-col md:gap-1 md:overflow-y-auto md:border-r md:border-b-0 md:px-2 md:py-2.5"
    >
      <p className="hidden px-1.5 pb-1.5 text-sm font-semibold text-ink md:block">{tr('addStep')}</p>
      <StepButtons onAdd={onAdd} />
      <p className="hidden px-1.5 pt-2 text-xs text-pretty text-muted md:block">{tr('selectANodeAndThe')}</p>
    </div>
  );
}
