import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { gateComment } from '../gates.ts';
import { changesBetween } from './changes.ts';
import { parseQuestions } from './questions.ts';

const questions = (md: string) => parseQuestions(md).questions.map(({ key: _key, ...q }) => q);

describe('open questions of a document', () => {
  it('reads the id, the reason, the options and the suggested one', () => {
    expect(
      questions(
        [
          '## 10. Open questions',
          '- **Q-1**: Who picks the language?',
          '  Why: This changes the order form.',
          '  - The country of the customer (suggested)',
          '  - The **customer** picks',
          '    in the order form',
          '- **Q-2**: What is the limit?',
          '',
          '## 11. Notes',
          'Nothing.',
        ].join('\n'),
      ),
    ).toEqual([
      {
        id: 'Q-1',
        text: 'Who picks the language?',
        why: 'This changes the order form.',
        options: [
          { text: 'The country of the customer', suggested: true },
          { text: 'The customer picks in the order form', suggested: false },
        ],
      },
      { id: 'Q-2', text: 'What is the limit?', why: null, options: [] },
    ]);
  });

  it('keeps one suggestion, so two options are never preselected', () => {
    const [q] = questions('- **Q-1**: Which?\n  - A (suggested)\n  - B (recommended)');
    expect(q!.options).toEqual([
      { text: 'A', suggested: true },
      { text: 'B', suggested: false },
    ]);
  });

  it('reads the free format of older documents as questions without options', () => {
    const md = [
      '# PRD',
      '## 9. Risks',
      '- a risk',
      '## 10. Open questions',
      '1. Can members edit?',
      '   - or only admins',
      '2. Who pays?',
      '',
      'And what about',
      'old invoices?',
      '### Later',
      '- When?',
      '## 11. Links',
      '- x',
    ].join('\n');
    expect(questions(md).map((q) => q.text)).toEqual(['Can members edit? - or only admins', 'Who pays?', 'And what about old invoices?', 'When?']);
    expect(questions(md).every((q) => q.id === null && q.options.length === 0)).toBe(true);
  });

  it('reads a Polish heading and a table', () => {
    const md = '## Otwarte pytania\n| Pytanie | Kto |\n|---|---|\n| Kto płaci? | Ala |';
    expect(questions(md).map((q) => q.text)).toEqual(['Kto płaci? · Ala']);
  });

  it.each(['None', '- None.', 'Brak', '- brak otwartych pytań', '-', ''])('has no question in %j', (body) => {
    expect(questions(`## Open questions\n${body}`)).toEqual([]);
  });

  it('ignores a question inside a code example and limits a very long list', () => {
    expect(questions('```\n- **Q-1**: example?\n```')).toEqual([]);
    const many = parseQuestions(Array.from({ length: 25 }, (_, i) => `- **Q-${i + 1}**: ${'x'.repeat(900)}`).join('\n'));
    expect(many.questions).toHaveLength(20);
    expect(many.more).toBe(5);
    expect(many.questions[0]!.text.length).toBeLessThanOrEqual(600);
  });

  it('reads the format that the newest prd-writing skill teaches', async () => {
    const skill = await readFile(new URL('../../../../../../catalog/skills/prd-writing/0.1.1/SKILL.md', import.meta.url), 'utf8');
    const template = /```markdown\n([\s\S]*?)```/.exec(skill)![1]!;
    expect(questions(template)).toMatchObject([{ id: 'Q-1', options: [{ suggested: true }, { suggested: false }] }]);
  });
});

describe('what changed between two versions', () => {
  it('compares requirements in a table and criteria in a list by id', () => {
    const before = '| ID | Requirement |\n|---|---|\n| R-1 | Export a file |\n| R-2 | German |\n\n- **AC-1**: a file\n- **AC-2**: same';
    const after = '| ID | Requirement |\n|---|---|\n| R-1 | Export two files |\n| R-3 | Same number |\n\n- **AC-1**: a file\n- **AC-2**:  same';
    expect(changesBetween(before, after)).toEqual([
      { kind: 'changed', id: 'R-1', text: 'Export two files', before: 'Export a file' },
      { kind: 'added', id: 'R-3', text: 'Same number', before: null },
      { kind: 'removed', id: 'R-2', text: 'German', before: null },
    ]);
  });
});

describe('the comment the next step gets', () => {
  const vote = (comment: string | null, decision: 'approve' | 'reject' = 'approve') => ({ userId: 'u', decision, comment, at: '' });

  it('keeps the answers of every person who approved', () => {
    expect(gateComment({ status: 'approved', comment: 'second', decisions: [vote('first'), vote(null), vote('second'), vote('second')] })).toBe('first\n\nsecond');
  });

  it('gives only the reason of a rejection', () => {
    expect(gateComment({ status: 'rejected', comment: 'no', decisions: [vote('fine'), vote('no', 'reject')] })).toBe('no');
    expect(gateComment({ status: 'approved', comment: null, decisions: [vote(null)] })).toBe('');
  });
});
