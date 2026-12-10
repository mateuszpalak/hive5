import { z } from 'zod';
import { MAX_AGENT_STATUS_EXPIRY_MINUTES, MAX_AGENT_STATUS_TEXT } from '@hive/contracts';
import { defineTool, type ToolDefinition } from '@hive/plugin-sdk';
import { fail, ok, type HiveToolsContext, type ToolDomain } from './shared.ts';

function setStatus(setStatusLine: NonNullable<HiveToolsContext['setStatusLine']>): ToolDefinition {
  return defineTool({
    name: 'set_status',
    description:
      'Set your short status visible to the whole team next to your name (e.g. the emoji "🔍" and the text "Reviewing PR #42"). Without expiresInMinutes the status disappears by itself when you finish this run; with expiresInMinutes it stays until then. Empty text and no emoji clear the status. Do not put private details from the conversation in the status; the whole organization sees it.',
    readOnly: true,
    inputSchema: z.object({
      text: z.string().trim().max(MAX_AGENT_STATUS_TEXT).describe(`what you are doing, briefly (max ${MAX_AGENT_STATUS_TEXT} characters); empty = clear the status`),
      emoji: z.string().trim().max(16).optional().describe('one emoji at the start of the status, e.g. 🔍, 🛠️, ⏳'),
      expiresInMinutes: z.number().int().min(1).max(MAX_AGENT_STATUS_EXPIRY_MINUTES).optional().describe('the status stays until then, also after the run ends'),
    }),
    handler: async (input) => {
      const emoji = input.emoji && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(input.emoji) && !/[\s<>"'`]/.test(input.emoji) ? input.emoji : null;
      if (input.emoji && !emoji) return fail('The emoji field takes only one emoji.');
      const text = input.text.replace(/\s+/g, ' ').trim();
      const expiresAt = input.expiresInMinutes && (text || emoji) ? new Date(Date.now() + input.expiresInMinutes * 60_000).toISOString() : null;
      const line = await setStatusLine({ emoji, text, expiresAt });
      if (!line) return ok({ cleared: true });
      return ok({
        status: { emoji: line.emoji, text: line.text, expiresAt: line.expiresAt },
        note: line.expiresAt ? 'The status stays until the given time.' : 'The status disappears when you finish this run.',
      });
    },
  });
}

function listOpenQuestionsTool(listOpenQuestions: NonNullable<HiveToolsContext['listOpenQuestions']>): ToolDefinition {
  return defineTool({
    name: 'list_open_questions',
    description:
      'Check what other agents (and you) already asked a person in the last 7 days: choice cards, approval requests and chat questions, with whether and how they answered. Use it before you ask something, so you do not duplicate questions. You see only questions from conversations the person you act for can read.',
    readOnly: true,
    inputSchema: z.object({
      person: z.string().trim().max(200).optional().describe('id, e-mail or name of the person; by default the person you work for'),
    }),
    handler: async (input) => {
      const res = await listOpenQuestions(input.person || null);
      if (!res.person) return fail('No such person in the organization.');
      return ok({
        person: res.person,
        questions: res.questions.map((q) => ({
          agent: q.agentName,
          kind: q.kind,
          question: q.question,
          askedAt: q.askedAt,
          where: q.where,
          answered: q.answered,
          answer: q.answer,
          answeredAt: q.answeredAt,
        })),
        ...(res.questions.length === 0 ? { note: 'No open or recently answered questions to this person.' } : {}),
      });
    },
  });
}

export const statusTools: ToolDomain = {
  tools: ({ c }) => [...(c.setStatusLine ? [setStatus(c.setStatusLine)] : []), ...(c.listOpenQuestions ? [listOpenQuestionsTool(c.listOpenQuestions)] : [])],
};
