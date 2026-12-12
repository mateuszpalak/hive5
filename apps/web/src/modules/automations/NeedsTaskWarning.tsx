import { Plus } from 'lucide-react';
import { Badge, Button } from '@/ui';
import type { Draft } from './logic';
import { needsTaskMessages } from './needs-task.messages';
import { canAddCreateTask, insertCreateTask, workflowTaskGap } from './needs-task';
import type { AutomationOptions } from './types';

const { t } = needsTaskMessages;

export function NeedsTaskWarning({ draft, index, workflows, onFix }: { draft: Draft; index: number; workflows: AutomationOptions['workflows'] | undefined; onFix: (next: Draft) => void }) {
  const gap = workflowTaskGap(draft, index, workflows);
  if (!gap) return null;
  const canAdd = canAddCreateTask(draft);
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-md border border-border-faint bg-surface-2 px-2.5 py-2 text-sm">
      <Badge tone="warning">{t('badge')}</Badge>
      <span className="min-w-0 flex-1 text-muted">{gap === 'no_task' ? t('noTask') : t('noProject')}</span>
      {gap === 'no_task' && (
        <Button size="sm" icon={<Plus className="size-4" aria-hidden />} disabled={!canAdd} title={canAdd ? undefined : t('tooManyActions')} onClick={() => onFix(insertCreateTask(draft, index))}>
          {t('addCreateTask')}
        </Button>
      )}
    </div>
  );
}
