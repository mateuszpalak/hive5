export interface EventOption {
  event: string;
  label: string;
  description?: string;
  variables: string[];
}

export const INTERNAL_EVENTS: EventOption[] = [
  { event: 'task.created', label: 'Task created', variables: ['task.id', 'task.title', 'task.description', 'task.priority', 'task.status', 'task.labels', 'projectId'] },
  {
    event: 'task.updated',
    label: 'Task changed',
    description: 'E.g. a status or assignee change',
    variables: ['task.id', 'task.title', 'task.status', 'task.assignee.kind', 'changes', 'projectId'],
  },
  {
    event: 'chat.message.created',
    label: 'New chat message',
    description: 'Use the "contains" filter to react to a phrase',
    variables: ['message.body', 'message.channelId', 'message.author.id', 'message.threadId'],
  },
  { event: 'workflow.run.updated', label: 'Workflow status change', variables: ['run.id', 'run.status', 'run.workflowId', 'run.taskId', 'projectId'] },
  { event: 'workflow.approval.requested', label: 'Approval gate waiting', variables: ['runId', 'nodeId', 'title', 'criteria'] },
  { event: 'agent.run.finished', label: 'Agent finished the work', variables: ['runId', 'agentId', 'status', 'result', 'error'] },
  { event: 'knowledge.doc.changed', label: 'Knowledge base change', variables: ['doc.title', 'doc.type', 'change'] },
  { event: 'project.created', label: 'Project created', variables: ['project.id', 'project.name'] },
  { event: 'org.member.added', label: 'New person in the organization', variables: ['member.userId', 'member.role'] },
];

const PULL_FEEDBACK_VARIABLES = ['pr.number', 'pr.title', 'pr.url', 'pr.author', 'pr.headSha', 'pr.fork', 'projectId'];

export const WEBHOOK_EVENT_LABELS: Record<string, Record<string, { label: string; variables: string[] }>> = {
  github: {
    'pull_request.opened': { label: 'Pull request opened', variables: ['repo', 'pr.number', 'pr.title', 'pr.body', 'pr.url', 'pr.author', 'pr.head', 'pr.base', 'pr.draft', 'projectId'] },
    'pull_request.reopened': { label: 'Pull request reopened', variables: ['repo', 'pr.number', 'pr.title', 'pr.url', 'projectId'] },
    'pull_request.synchronize': { label: 'New commits in a pull request', variables: ['repo', 'pr.number', 'pr.title', 'pr.headSha', 'projectId'] },
    'pull_request.ready_for_review': { label: 'Pull request ready for review', variables: ['repo', 'pr.number', 'pr.title', 'pr.url', 'projectId'] },
    'pull_request.closed': { label: 'Pull request closed / merged', variables: ['repo', 'pr.number', 'pr.title', 'pr.merged', 'projectId'] },
    'checks.finished': {
      label: 'Checks finished on a pull request',
      variables: ['repo', 'pr.head', 'pr.base', 'checks.conclusion', 'checks.failed', 'checks.failed.0.name', 'checks.failed.0.url', 'checks.url', ...PULL_FEEDBACK_VARIABLES],
    },
    'review.submitted': { label: 'Review submitted', variables: ['repo', 'pr.head', 'pr.base', 'review.state', 'review.author', 'review.body', 'review.url', 'review.id', ...PULL_FEEDBACK_VARIABLES] },
    'review_comment.created': {
      label: 'Review comment on the code',
      variables: ['repo', 'pr.head', 'pr.base', 'comment.author', 'comment.body', 'comment.path', 'comment.line', 'comment.url', 'comment.reviewId', ...PULL_FEEDBACK_VARIABLES],
    },
    'merge_conflict.found': { label: 'Pull request got a merge conflict', variables: ['repo', 'pr.head', 'pr.base', 'conflict.base', ...PULL_FEEDBACK_VARIABLES] },
    'pull_request.*': { label: 'Any pull request event', variables: ['action', 'repo', 'pr.number', 'pr.title', 'projectId'] },
  },
  sentry: {
    'issue.created': { label: 'New error (issue)', variables: ['issue.id', 'issue.shortId', 'issue.title', 'issue.culprit', 'issue.level', 'issue.url', 'issue.count', 'sentryProject', 'projectId'] },
    'issue.unresolved': { label: 'Error came back (regression)', variables: ['issue.id', 'issue.title', 'issue.url', 'projectId'] },
    'issue.resolved': { label: 'Error marked as resolved', variables: ['issue.id', 'issue.title', 'projectId'] },
    'issue.assigned': { label: 'Error assigned', variables: ['issue.id', 'issue.title', 'projectId'] },
    'event_alert.triggered': { label: 'Alert rule', variables: ['issue.id', 'issue.title', 'issue.url', 'alert.rule', 'projectId'] },
    'issue.*': { label: 'Any error event', variables: ['action', 'issue.id', 'issue.title', 'projectId'] },
  },
  linear: {
    'issue.created': { label: 'New issue in Linear', variables: ['issue.id', 'issue.title', 'issue.url', 'projectId'] },
    'issue.updated': { label: 'Issue changed in Linear', variables: ['issue.id', 'issue.title', 'projectId'] },
  },
};

export const COMMON_VARIABLES = ['automation.name', 'date', 'now', 'projectId', 'trigger.kind', 'trigger.event', 'task.id', 'task.number', 'actions.0.result'];
