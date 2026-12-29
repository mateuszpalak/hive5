import { describe, expect, it } from 'vitest';
import { firstSentence, givenRunTitle, runDisplayTitle, runMessage, workflowStepTitle } from './run-prompt.ts';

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

describe('the title of a workflow step', () => {
  const step = (task: string) => `Prepare a PRD for the task.\n\nConversation context (if any):\n\n---\nRun context:\nWorkflow: Feature delivery\nStep: PRD${task}`;
  const context = { workflowRunId: 'w1' };

  it('names the step and its task, or the workflow when there is no task', () => {
    expect(runDisplayTitle({ prompt: step('\nTask: Google sign-in (beta) (#12)\nTask description:\nMore'), context })).toBe('PRD: Google sign-in (beta)');
    expect(runDisplayTitle({ prompt: step(''), context })).toBe('Feature delivery: PRD');
    expect(workflowStepTitle({ workflow: 'Release', step: 'Notes', task: ' ' })).toBe('Release: Notes');
  });

  it('is read only for a run of a workflow', () => {
    expect(runDisplayTitle({ prompt: step('\nTask: Cart (#1)') })).toBe('Prepare a PRD for the task');
  });
});

describe('the first sentence of an instruction', () => {
  it.each([
    ['Prepare a plan for "Cart v1.2 checkout".\n\nPRD:\n# PRD\nMore', 'Prepare a plan for "Cart v1.2 checkout"'],
    ['## **Fix** the `cart`\n\n- one', 'Fix the cart'],
    ['Check the invoice, e.g. the total. Then write to Ala.', 'Check the invoice, e.g. the total'],
    ['Popraw koszyk na telefonie. Żadnych innych zmian.', 'Popraw koszyk na telefonie'],
    ['Hi. Fix the cart, please', 'Hi. Fix the cart, please'],
    ['Why does it fail?', 'Why does it fail?'],
    ['', ''],
  ])('%j', (prompt, title) => {
    expect(firstSentence(prompt)).toBe(title);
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
