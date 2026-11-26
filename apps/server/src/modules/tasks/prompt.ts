import type { Task, TaskLink } from '@hive/contracts';
import type { TaskColumn, TaskComment } from './types.ts';

const PRIORITY_PL: Record<Task['priority'], string> = {
  none: 'brak',
  low: 'niski',
  medium: 'średni',
  high: 'wysoki',
  urgent: 'pilny',
};

export function describeLink(link: TaskLink): string {
  switch (link.kind) {
    case 'message':
      return `wiadomość czatu ${link.messageId} (kanał ${link.channelId})`;
    case 'workflow_run':
      return `przebieg workflow ${link.runId}`;
    case 'knowledge':
      return `dokument wiedzy ${link.docId}`;
    case 'url':
      return link.title ? `${link.title} — ${link.url}` : link.url;
  }
}

/**
 * Prompt for an agent working on a task: the task itself, its conversation context, links,
 * recent comments and the extra instruction of the person who assigned it.
 */
export function buildAgentPrompt(input: {
  task: Task;
  key: string;
  columns: TaskColumn[];
  comments?: TaskComment[];
  instruction?: string;
}): string {
  const { task, key, columns } = input;
  const column = columns.find((c) => c.key === task.status);
  const lines: string[] = [];
  lines.push(`Przypisano Ci zadanie ${key}: ${task.title}`);
  lines.push('');
  lines.push(`- Status: ${column?.name ?? task.status}`);
  lines.push(`- Priorytet: ${PRIORITY_PL[task.priority]}`);
  if (task.labels.length) lines.push(`- Etykiety: ${task.labels.join(', ')}`);
  if (task.dueAt) lines.push(`- Termin: ${task.dueAt.slice(0, 10)}`);
  if (task.source.kind !== 'hive') lines.push(`- Źródło: ${task.source.kind}${task.source.url ? ` (${task.source.url})` : ''}`);
  lines.push(`- ID zadania w Hive5: ${task.id}`);
  if (task.description.trim()) {
    lines.push('', '## Opis', task.description.trim());
  }
  const transcript = task.context.conversation?.transcript;
  if (transcript?.trim()) {
    lines.push('', '## Kontekst — rozmowa, z której powstało zadanie', transcript.trim());
  }
  if (task.links.length) {
    lines.push('', '## Powiązane', ...task.links.map((l) => `- ${describeLink(l)}`));
  }
  const comments = (input.comments ?? []).slice(-10);
  if (comments.length) {
    lines.push('', '## Ostatnie komentarze');
    for (const c of comments) lines.push(`- (${c.author.kind}) ${c.body.replace(/\s+/g, ' ').slice(0, 500)}`);
  }
  if (input.instruction?.trim()) {
    lines.push('', '## Instrukcja', input.instruction.trim());
  }
  lines.push(
    '',
    'Wykonaj zadanie. Aktualizuj jego status narzędziem update_task, a na koniec podsumuj, co zostało zrobione i co wymaga uwagi człowieka.',
  );
  return lines.join('\n');
}
