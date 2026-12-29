import { clipText, type DocumentQuestion, type DocumentQuestionOption } from '@hive/contracts';
import { itemForms, listedItems, plainText } from '../evidence/criteria.ts';

const MAX_QUESTIONS = 20;
const MAX_OPTIONS = 8;
const MAX_QUESTION_CHARS = 600;
const MAX_WHY_CHARS = 1000;
const MAX_OPTION_CHARS = 400;

const QUESTION = itemForms('Q');
const HEADING = /^(#{1,6})\s+(.*)$/;
const OPEN_QUESTIONS = /\b(open (questions|issues)|questions for the team|otwarte (pytania|kwestie)|pytania otwarte|pytania do zespołu)/i;
const FENCE = /^\s*(?:```|~~~)/;
const LIST_ITEM = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;
const TABLE_ROW = /^\s*\|(.*?)\|?\s*$/;
const TABLE_RULE = /^\s*\|?[\s:|-]+\|?\s*$/;
const OPTION = /^[-*+]\s+(?:\[[ xX]\]\s+)?(.*)$/;
const SUGGESTED = /\s*\((?:suggested|recommended|sugerowane|proponowane)\)\s*\.?/i;
const WHY = /^(?:[*_]{0,2})(?:why|dlaczego)(?:[*_]{0,2})\s*:(?:[*_]{0,2})\s*/i;
const NOTHING_OPEN = /^\W*(?:none|nothing|no open questions|n\/a|brak|nie ma)\b[^?]{0,40}$/i;

const oneLine = (text: string) => plainText([text]).replace(/\s+/g, ' ').trim();

function optionsOf(lines: readonly string[]): DocumentQuestionOption[] {
  let suggestedSeen = false;
  return lines.slice(0, MAX_OPTIONS).map((line) => {
    const suggested = !suggestedSeen && SUGGESTED.test(line);
    suggestedSeen ||= suggested;
    return { text: clipText(line.replace(SUGGESTED, '').trim(), MAX_OPTION_CHARS), suggested };
  });
}

function numberedQuestions(markdown: string): Omit<DocumentQuestion, 'key'>[] {
  return listedItems(markdown, QUESTION).map(({ id, lines }) => {
    const text: string[] = [];
    const why: string[] = [];
    const options: string[] = [];
    let into = text;
    for (const line of lines) {
      const option = OPTION.exec(line);
      const reason = (option?.[1] ?? line).trim();
      if (WHY.test(reason)) {
        into = why;
        why.push(reason.replace(WHY, ''));
      } else if (option) options.push(oneLine(option[1]!));
      else if (options.length && line) options[options.length - 1] += ` ${oneLine(line)}`;
      else into.push(line);
    }
    return { id: id.toUpperCase(), text: oneLine(text.join(' ')), why: oneLine(why.join(' ')) || null, options: optionsOf(options.filter(Boolean)) };
  });
}

function openQuestionLines(markdown: string): string[] {
  const out: string[] = [];
  let level = 0;
  let fenced = false;
  for (const line of markdown.split(/\r\n?|\n/)) {
    if (FENCE.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const heading = HEADING.exec(line);
    if (heading && (!level || heading[1]!.length <= level)) level = OPEN_QUESTIONS.test(heading[2]!) ? heading[1]!.length : 0;
    else if (level) out.push(heading ? '' : line);
  }
  return out;
}

function plainQuestions(markdown: string): Omit<DocumentQuestion, 'key'>[] {
  const lines = openQuestionLines(markdown);
  const found: string[] = [];
  let continues = false;
  let table = false;
  for (const [index, line] of lines.entries()) {
    const row = TABLE_ROW.exec(line);
    const item = LIST_ITEM.exec(line);
    if (row) {
      const isHeader = !table && TABLE_RULE.test(lines[index + 1] ?? '');
      table = true;
      if (!isHeader && !TABLE_RULE.test(line)) found.push(row[1]!.split('|').map(oneLine).filter(Boolean).join(' · '));
      continues = false;
      continue;
    }
    table = false;
    if (!line.trim()) continues = false;
    else if (found.length && ((item && item[1]!.length > 1) || (!item && continues))) found[found.length - 1] += ` ${oneLine(line)}`;
    else {
      found.push(oneLine(item?.[2] ?? line));
      continues = true;
    }
  }
  return found.filter((text) => /\p{L}/u.test(text) && !NOTHING_OPEN.test(text)).map((text) => ({ id: null, text, why: null, options: [] }));
}

export function parseQuestions(markdown: string): { questions: DocumentQuestion[]; more: number } {
  const numbered = numberedQuestions(markdown).filter((q) => q.text);
  const all = numbered.length ? numbered : plainQuestions(markdown);
  const questions = all.slice(0, MAX_QUESTIONS).map((q, index) => ({
    ...q,
    key: `${index}:${q.id ?? ''}`,
    text: clipText(q.text, MAX_QUESTION_CHARS),
    why: q.why && clipText(q.why, MAX_WHY_CHARS),
  }));
  return { questions, more: all.length - questions.length };
}
