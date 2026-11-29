/**
 * Static descriptions of the trigger events shown in the automation editor, with the template
 * variables each one provides. Webhook events of installed apps come from their manifests;
 * the labels below make the known ones readable.
 */

export interface EventOption {
  event: string;
  label: string;
  description?: string;
  /** variables usable in action templates and filters ({{task.title}} …) */
  variables: string[];
}

export const INTERNAL_EVENTS: EventOption[] = [
  { event: 'task.created', label: 'Utworzono zadanie', variables: ['task.id', 'task.title', 'task.description', 'task.priority', 'task.status', 'task.labels', 'projectId'] },
  {
    event: 'task.updated',
    label: 'Zmieniono zadanie',
    description: 'Np. zmiana statusu lub przypisania',
    variables: ['task.id', 'task.title', 'task.status', 'task.assignee.kind', 'changes', 'projectId'],
  },
  {
    event: 'chat.message.created',
    label: 'Nowa wiadomość na czacie',
    description: 'Użyj filtra „zawiera”, by reagować na frazę',
    variables: ['message.body', 'message.channelId', 'message.author.id', 'message.threadId'],
  },
  { event: 'workflow.run.updated', label: 'Zmiana statusu workflow', variables: ['run.id', 'run.status', 'run.workflowId', 'run.taskId', 'projectId'] },
  { event: 'workflow.approval.requested', label: 'Bramka akceptacji czeka', variables: ['runId', 'nodeId', 'title', 'criteria'] },
  { event: 'agent.run.finished', label: 'Agent zakończył pracę', variables: ['runId', 'agentId', 'status', 'result', 'error'] },
  { event: 'knowledge.doc.changed', label: 'Zmiana w bazie wiedzy', variables: ['doc.title', 'doc.type', 'change'] },
  { event: 'project.created', label: 'Utworzono projekt', variables: ['project.id', 'project.name'] },
  { event: 'org.member.added', label: 'Nowa osoba w organizacji', variables: ['member.userId', 'member.role'] },
];

export const WEBHOOK_EVENT_LABELS: Record<string, Record<string, { label: string; variables: string[] }>> = {
  github: {
    'pull_request.opened': { label: 'Otwarto pull request', variables: ['repo', 'pr.number', 'pr.title', 'pr.body', 'pr.url', 'pr.author', 'pr.head', 'pr.base', 'pr.draft', 'projectId'] },
    'pull_request.reopened': { label: 'Ponownie otwarto pull request', variables: ['repo', 'pr.number', 'pr.title', 'pr.url', 'projectId'] },
    'pull_request.synchronize': { label: 'Nowe commity w pull requeście', variables: ['repo', 'pr.number', 'pr.title', 'pr.headSha', 'projectId'] },
    'pull_request.ready_for_review': { label: 'Pull request gotowy do review', variables: ['repo', 'pr.number', 'pr.title', 'pr.url', 'projectId'] },
    'pull_request.closed': { label: 'Zamknięto / zmergowano pull request', variables: ['repo', 'pr.number', 'pr.title', 'pr.merged', 'projectId'] },
    'pull_request.*': { label: 'Dowolne zdarzenie pull requesta', variables: ['action', 'repo', 'pr.number', 'pr.title', 'projectId'] },
  },
  sentry: {
    'issue.created': { label: 'Nowy błąd (issue)', variables: ['issue.id', 'issue.shortId', 'issue.title', 'issue.culprit', 'issue.level', 'issue.url', 'issue.count', 'sentryProject', 'projectId'] },
    'issue.unresolved': { label: 'Błąd wrócił (regresja)', variables: ['issue.id', 'issue.title', 'issue.url', 'projectId'] },
    'issue.resolved': { label: 'Błąd oznaczony jako rozwiązany', variables: ['issue.id', 'issue.title', 'projectId'] },
    'issue.assigned': { label: 'Przypisano błąd', variables: ['issue.id', 'issue.title', 'projectId'] },
    'event_alert.triggered': { label: 'Reguła alertu', variables: ['issue.id', 'issue.title', 'issue.url', 'alert.rule', 'projectId'] },
    'issue.*': { label: 'Dowolne zdarzenie błędu', variables: ['action', 'issue.id', 'issue.title', 'projectId'] },
  },
  linear: {
    'issue.created': { label: 'Nowe zgłoszenie w Linear', variables: ['issue.id', 'issue.title', 'issue.url', 'projectId'] },
    'issue.updated': { label: 'Zmiana zgłoszenia w Linear', variables: ['issue.id', 'issue.title', 'projectId'] },
  },
};

/** Always-available template variables. */
export const COMMON_VARIABLES = ['automation.name', 'date', 'now', 'projectId', 'trigger.kind', 'trigger.event', 'task.id', 'task.number', 'actions.0.result'];
