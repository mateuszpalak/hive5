const TASK_RUN_OPENING = /^(?:[^\n]* continues an earlier run \([^\n]*\n- Original instruction: )?You were assigned the task \S+: ([^\n]+)/;

export interface TitledRun {
  prompt: string;
  context?: { runTitle?: unknown; taskId?: unknown } | null | undefined;
}

export function givenRunTitle({ prompt, context }: TitledRun): string | null {
  const named = typeof context?.runTitle === 'string' ? context.runTitle.trim() : '';
  if (named) return named;
  if (typeof context?.taskId !== 'string') return null;
  return TASK_RUN_OPENING.exec(prompt)?.[1]?.replaceAll('&lt;', '<').trim() || null;
}

export function runDisplayTitle(run: TitledRun): string {
  return (givenRunTitle(run) ?? run.prompt).replace(/\s+/g, ' ').trim();
}

const TASK_DESCRIPTION = /\n## Description\n<task_description>\n([\s\S]*?)\n<\/task_description>/;
const TASK_BLOCKS = /<(task_description|task_conversation|task_comments)>\n[\s\S]*?\n<\/\1>/g;
const TASK_INSTRUCTION = /\n## Instruction\n([\s\S]*)\n\nDo the task\. [^\n]*$/;
const CONTINUED_IN_NEW_SESSION = /^[^\n]* continues an earlier run \([^\n]*\n- Original instruction: [\s\S]* may have changed since\.\n\nNew instruction:\n([\s\S]*)$/;
const REVISION = /^A revision of version v\d+ of your result [^\n]*\n\n([\s\S]*)\n\nMake the fixes in the same working directory\.$/;

export function runMessage({ prompt, context }: TitledRun): string {
  const continued = CONTINUED_IN_NEW_SESSION.exec(prompt)?.[1] ?? REVISION.exec(prompt)?.[1];
  if (continued !== undefined) return continued.trim();
  if (typeof context?.taskId !== 'string' || !prompt.startsWith('You were assigned the task ')) return prompt;
  const description = TASK_DESCRIPTION.exec(prompt)?.[1] ?? '';
  const instruction = TASK_INSTRUCTION.exec(prompt.replace(TASK_BLOCKS, ''))?.[1] ?? '';
  return [description, instruction]
    .map((part) => part.replaceAll('&lt;', '<').trim())
    .filter(Boolean)
    .join('\n\n');
}
