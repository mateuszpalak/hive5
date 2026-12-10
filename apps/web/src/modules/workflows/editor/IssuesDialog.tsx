import { Badge, Dialog, ListGroup } from '@/ui';
import { workflowsMessages } from '../messages';
import type { GraphIssue } from '../types';

const { t: tr } = workflowsMessages;

export function IssuesDialog({ open, issues, onPick, onClose }: { open: boolean; issues: GraphIssue[]; onPick: (issue: GraphIssue) => void; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title={tr('workflowValidation')} size="md">
      {issues.length === 0 ? (
        <p className="text-sm text-muted">{tr('noProblemsFound')}</p>
      ) : (
        <ListGroup>
          {issues.map((i, k) => (
            <li key={k}>
              <button
                type="button"
                className="flex min-h-control-lg w-full items-start gap-2 px-3 py-2 text-left text-sm text-fg transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                onClick={() => onPick(i)}
              >
                <Badge tone={i.level === 'error' ? 'danger' : 'warning'} className="shrink-0">
                  {i.level === 'error' ? tr('draft.issueError') : tr('draft.issueWarning')}
                </Badge>
                <span className="min-w-0">{i.message}</span>
              </button>
            </li>
          ))}
        </ListGroup>
      )}
    </Dialog>
  );
}
