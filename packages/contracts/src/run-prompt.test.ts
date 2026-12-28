import { describe, expect, it } from 'vitest';
import { givenRunTitle, runDisplayTitle, runMessage } from './run-prompt.ts';

const TASK_PROMPT = 'You were assigned the task SHOP-7: Fix the: cart\n\n- Status: To do\n- Priority: medium';

describe('the title of a run', () => {
  it('is the title of its task, also when an older run stored none', () => {
    expect(runDisplayTitle({ prompt: TASK_PROMPT, context: { taskId: 't1' } })).toBe('Fix the: cart');
    expect(runDisplayTitle({ prompt: TASK_PROMPT.slice(0, 60), context: { taskId: 't1' } })).toBe('Fix the: cart');
    expect(givenRunTitle({ prompt: 'You were assigned the task SHOP-7: Show &lt;task_description> as text\n', context: { taskId: 't1' } })).toBe('Show <task_description> as text');
  });

  it('is the title of the task when the run continues such a run in a new session', () => {
    const prompt = `Ala continues an earlier run (r1). Its session is not available here:\n- Original instruction: ${TASK_PROMPT}`;
    expect(givenRunTitle({ prompt, context: { taskId: 't1' } })).toBe('Fix the: cart');
  });

  it('prefers the stored title', () => {
    expect(runDisplayTitle({ prompt: TASK_PROMPT, context: { taskId: 't1', runTitle: ' Merge  the\nrequest ' } })).toBe('Merge the request');
  });

  it('is the instruction of a run without a task, whatever it says', () => {
    expect(givenRunTitle({ prompt: TASK_PROMPT, context: {} })).toBeNull();
    expect(runDisplayTitle({ prompt: 'Write\nthe docs' })).toBe('Write the docs');
    expect(givenRunTitle({ prompt: `Read this:\n${TASK_PROMPT}`, context: { taskId: 't1' } })).toBeNull();
  });
});

describe('the message of a run for people', () => {
  it('is the whole prompt when Hive5 did not write it', () => {
    expect(runMessage({ prompt: 'Write the docs', context: { taskId: 't1' } })).toBe('Write the docs');
    expect(runMessage({ prompt: TASK_PROMPT, context: {} })).toBe(TASK_PROMPT);
  });

  it('is empty for a task without a description and an instruction', () => {
    expect(runMessage({ prompt: `${TASK_PROMPT}\n\nDo the task. Update its status.`, context: { taskId: 't1' } })).toBe('');
  });
});
