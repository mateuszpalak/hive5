import type { ReactNode } from 'react';
import { FileText, X } from 'lucide-react';
import { Button, cn } from '@/ui';
import { canvasMessages } from './messages';

const { t } = canvasMessages;

export interface CanvasFrameProps {
  layout: 'panel' | 'page';
  title: string;
  meta?: ReactNode;
  actions?: ReactNode;
  onClose?: (() => void) | undefined;
  strip?: ReactNode;
  aside?: ReactNode;
  narrow?: boolean;
  children: ReactNode;
}

export function CanvasFrame(props: CanvasFrameProps) {
  return props.layout === 'page' ? <PageFrame {...props} /> : <PanelFrame {...props} />;
}

function PanelFrame({ title, meta, actions, onClose, children }: CanvasFrameProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-4">
        <FileText className="size-4 shrink-0 text-muted" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold">{title}</h2>
          {meta}
        </div>
        <div className="flex shrink-0 items-center gap-1">{actions}</div>
        {onClose && (
          <Button variant="ghost" size="icon-sm" aria-label={t('closeDocument')} onClick={onClose}>
            <X className="size-4" />
          </Button>
        )}
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 scrollbar-thin sm:p-5">{children}</div>
    </div>
  );
}

function PageFrame({ title, meta, actions, strip, aside, narrow, children }: CanvasFrameProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {strip && <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-4 py-2.5 text-small text-muted sm:px-5">{strip}</div>}
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-2.5 sm:px-5">
        <div className="min-w-0 flex-1 basis-48">
          <h2 className="truncate text-sm font-medium text-ink">{title}</h2>
          {meta}
        </div>
        <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
      </header>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col overflow-y-auto px-4 py-6 scrollbar-thin sm:px-8 lg:px-14 lg:py-8">
          <div className={cn('flex min-h-0 w-full flex-1 flex-col', narrow && 'max-w-170')}>{children}</div>
        </div>
        {aside}
      </div>
    </div>
  );
}
