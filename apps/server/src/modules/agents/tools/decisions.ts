import { z } from 'zod';
import {
  CHOICE_KEYS,
  MAX_CHOICE_EXPIRY_MINUTES,
  MAX_CHOICE_OPTIONS,
  DEFAULT_AGENT_DECISION_TIMEOUT_SECONDS,
  MAX_AGENT_DECISION_TIMEOUT_SECONDS,
  MAX_DECISION_CONTEXT,
  MIN_DECISION_TIMEOUT_SECONDS,
  choicesFallbackText,
  decisionOptionInputSchema,
  decisionOutcome,
  parseDurationSeconds,
  MAX_AGENT_DECISION_CONTEXT_CHARS,
  MAX_AGENT_DECISION_REASON_CHARS,
  type AgentDecision,
  type AgentDecisionInput,
  type AgentDecisionOption,
  type AgentDecisionSource,
  type Decision,
  type MessageChoices,
} from '@hive/contracts';
import { defineTool, type ToolDefinition, type ToolResult } from '@hive/plugin-sdk';
import { fail, ok, unavailable, type HiveToolsContext, type ToolDomain, type ToolScope } from './shared.ts';

interface DecideInput {
  source: AgentDecisionSource;
  question: string;
  options: readonly { label: string; description?: string | undefined; recommended?: boolean | undefined }[];
  reason: string | undefined;
  context?: string | undefined;
}

const DECIDE_RULES =
  'In this run you decide on your own ("Decide and report"): give 2-6 options, mark exactly one as recommended, and give a reason. The recommended option is recorded, returned at once and reported to people, who may change it later; continue the work with it. If the choice cannot be undone (deleting data, sending something outside, spending money), set impact "irreversible": then the question waits for a person as usual.';

async function decideAndReport(record: (d: AgentDecisionInput) => Promise<AgentDecision>, input: DecideInput): Promise<ToolResult> {
  const { options } = input;
  const recommended = options.flatMap((o, i) => (o.recommended ? [i] : []));
  const reason = input.reason?.trim() ?? '';
  const missing = [
    options.length < 2 ? 'give 2-6 options' : '',
    recommended.length !== 1 ? 'mark exactly one option as recommended' : '',
    !reason ? 'give a reason for the recommended option' : '',
  ].filter(Boolean);
  if (missing.length)
    return fail(`In "Decide and report" mode you decide on your own: ${missing.join(', ')}, then call again. If the choice cannot be undone, set impact "irreversible" to wait for a person instead.`);
  const keyed: AgentDecisionOption[] = options.map((o, i) => ({
    key: CHOICE_KEYS[i]!,
    label: o.label,
    ...(o.description ? { description: o.description } : {}),
    ...(i === recommended[0] ? { recommended: true } : {}),
  }));
  const chosen = keyed[recommended[0]!]!;
  let decision: AgentDecision;
  try {
    decision = await record({
      source: input.source,
      question: input.question,
      options: keyed,
      chosenKey: chosen.key,
      reason: reason.slice(0, MAX_AGENT_DECISION_REASON_CHARS),
      impact: 'reversible',
      ...(input.context?.trim() ? { context: input.context.slice(0, MAX_AGENT_DECISION_CONTEXT_CHARS) } : {}),
    });
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
  return ok({
    status: 'decided',
    decided_by: 'agent',
    decision_id: decision.id,
    key: chosen.key,
    choice: chosen.label,
    reason: decision.reason,
    note: 'Your recommended option is recorded and reported to the people you work for; they may change it later, and then you get a new turn with their choice. Continue the work with this option now, without waiting or ending the turn.',
  });
}

function decisionMode(c: HiveToolsContext) {
  const recordDecision = c.recordDecision;
  const decide = c.decisionMode === 'decide_and_report' && Boolean(recordDecision);
  const decideFields = decide
    ? {
        reason: z.string().max(MAX_AGENT_DECISION_REASON_CHARS).optional().describe('why the recommended option (required unless impact is "irreversible"); shown to people as your reasoning'),
        impact: z.enum(['reversible', 'irreversible']).default('reversible').describe('"irreversible" when the choice cannot be undone: then a person decides and the call waits as usual'),
      }
    : {};
  return { decide, recordDecision, decideFields };
}

const isIrreversible = (input: object): boolean => (input as { impact?: unknown }).impact === 'irreversible';
const reasonOf = (input: object): string | undefined => {
  const r = (input as { reason?: unknown }).reason;
  return typeof r === 'string' ? r : undefined;
};

function askChoices(s: ToolScope): ToolDefinition {
  const { c, agentActor } = s;
  const { decide, recordDecision, decideFields } = decisionMode(c);
  return defineTool({
    name: 'ask_choices',
    description: decide
      ? `Choose between a few clear options (2-6, letters A-F) and keep working. ${DECIDE_RULES} Only with impact "irreversible" a choice card goes to the person in this conversation and you end the turn as usual.`
      : 'Ask the person in this conversation a question with ready answers (a choice card A-F, max 6 options, optionally "Other answer…"). Use it when you need a decision between a few clear options, instead of a numbered list in the text. After the call end the turn and do not repeat the options in the reply: the choice comes as an ordinary message from that person and starts you again.',
    readOnly: true,
    inputSchema: z.object({
      question: z.string().min(1).max(500).describe('the question, briefly'),
      options: z
        .array(
          z.object({
            label: z.string().min(1).max(120).describe('a short label'),
            description: z.string().max(300).optional().describe('one sentence of explanation'),
            ...(decide ? { recommended: z.boolean().optional().describe('your recommendation: exactly one option') } : {}),
          }),
        )
        .min(2)
        .max(MAX_CHOICE_OPTIONS)
        .describe('2-6 options; they get the letters A-F in this order'),
      allowOther: z.boolean().default(true).describe('allow answering in your own words'),
      multiple: z.boolean().default(false).describe('several options can be chosen'),
      answerBy: z.enum(['requester', 'anyone']).default('requester').describe('requester: the person you work for answers; anyone: anyone who can write in the conversation'),
      expiresInMinutes: z.number().int().min(1).max(MAX_CHOICE_EXPIRY_MINUTES).optional().describe('after this time the card stops accepting answers'),
      ...decideFields,
    }),
    handler: async (input) => {
      if (decide && recordDecision && !isIrreversible(input)) {
        const options = input.options as { label: string; description?: string; recommended?: boolean }[];
        return decideAndReport(recordDecision, { source: 'ask_choices', question: input.question, options, reason: reasonOf(input) });
      }
      const chat = c.services.optional('chat');
      if (!chat) return unavailable('chat');
      const channelId = c.context.channelId;
      if (!channelId) return fail('A choice card works only in a chat conversation, and this run does not come from a conversation. Ask the question in your reply.');
      const choices: MessageChoices = {
        question: input.question,
        options: input.options.map((o, i) => ({ key: CHOICE_KEYS[i]!, label: o.label, ...(o.description ? { description: o.description } : {}) })),
        allowOther: input.allowOther,
        multiple: input.multiple,
        agentId: c.agent.id,
        addressedTo: input.answerBy === 'anyone' ? null : c.actingUserId,
        expiresAt: input.expiresInMinutes ? new Date(Date.now() + input.expiresInMinutes * 60_000).toISOString() : null,
      };
      const conversationId = c.context['conversationId'];
      const message = await chat.postMessage({
        channelId,
        author: agentActor,
        body: choicesFallbackText(choices.question, choices.options, choices.allowOther),
        orgId: c.orgId,
        onBehalfOf: c.actingUserId,
        ...(c.context.threadId ? { threadId: c.context.threadId } : {}),
        ...(typeof conversationId === 'string' ? { conversationId } : {}),
        metadata: { agentRunId: c.runId, choices: choices as never },
      });
      return ok({
        posted: { id: message.id, keys: choices.options.map((o) => o.key) },
        note: 'Choice card sent. End the turn now without repeating the options; the answer comes as a new message.',
      });
    },
  });
}

function requestDecision(s: ToolScope): ToolDefinition {
  const { c } = s;
  const { decide, recordDecision, decideFields } = decisionMode(c);
  return defineTool({
    name: 'request_decision',
    description: decide
      ? `Decide a question you cannot go on without and keep working. ${DECIDE_RULES} Returns {status: "decided", decided_by: "agent", key, choice, reason, decision_id}. With impact "irreversible" the question goes to a person as a choice card and this call WAITS for the answer (default 30m, max 24h): {status: "answered", choice, key, …} or {status: "timed_out"} / {status: "cancelled"}. A decision never replaces a required approval (gates, tool permissions).`
      : 'Ask a person for a decision and WAIT for the answer (this call blocks until the answer or until the time runs out). The question goes as a choice card to this conversation (without a conversation: to a direct message with the person you work for), to the Notice Island and to the Inbox, with a waiting sound. Returns {status: "answered", choice, key, text, answered_by, answered_at} or {status: "timed_out"} / {status: "cancelled"}. Without options the question is Yes / No. Use it when you cannot go on without this decision; when you can end the turn and wait for a message, use ask_choices. A person decision does not replace a required approval (gates, tool permissions).',
    readOnly: true,
    inputSchema: z.object({
      question: z.string().trim().min(1).max(500).describe('the question, briefly'),
      options: z
        .array(decisionOptionInputSchema)
        .max(MAX_CHOICE_OPTIONS)
        .default([])
        .refine((o) => o.length !== 1, 'give at least two options or none (Yes / No)')
        .describe('0 or 2-6 options {label, description?, recommended?}; they get the letters A-F'),
      allow_free_text: z.boolean().default(false).describe('allow answering in your own words'),
      addressee: z
        .string()
        .trim()
        .max(200)
        .optional()
        .describe('who answers: @handle, e-mail or name; by default "channel": anyone who can write in the conversation (in a 1:1 conversation: that person)'),
      timeout: z.string().trim().max(20).optional().describe('how long to wait, e.g. "10m", "2h" (default 30m, max 24h)'),
      expires_at: z.iso.datetime({ offset: true }).optional().describe('or the exact answer deadline (ISO 8601), max 24 h from now'),
      context: z.string().max(MAX_DECISION_CONTEXT).optional().describe('markdown context under the question: what happens after each answer'),
      ...decideFields,
    }),
    handler: async (input, call) => {
      if (decide && recordDecision && !isIrreversible(input)) {
        return decideAndReport(recordDecision, { source: 'request_decision', question: input.question, options: input.options, reason: reasonOf(input), context: input.context });
      }
      const decisions = c.services.optional('chat')?.decisions;
      if (!decisions) return unavailable('chat');
      const now = Date.now();
      let seconds = DEFAULT_AGENT_DECISION_TIMEOUT_SECONDS;
      if (input.expires_at) seconds = Math.ceil((new Date(input.expires_at).getTime() - now) / 1000);
      else if (input.timeout) {
        const parsed = parseDurationSeconds(input.timeout);
        if (parsed === null) return fail('The timeout field takes a time like "30s", "10m", "2h".');
        seconds = parsed;
      }
      if (seconds < MIN_DECISION_TIMEOUT_SECONDS || seconds > MAX_AGENT_DECISION_TIMEOUT_SECONDS) return fail('You can wait for a decision from 10 seconds to 24 hours.');
      const conversationId = c.context['conversationId'];
      let requested: Decision;
      try {
        requested = await decisions.request({
          orgId: c.orgId,
          asker: { kind: 'agent', id: c.agent.id, onBehalfOf: c.actingUserId, runId: c.runId },
          channelId: c.context.channelId ?? null,
          ...(c.context.channelId && c.context.threadId ? { threadId: c.context.threadId } : {}),
          ...(c.context.channelId && typeof conversationId === 'string' ? { conversationId } : {}),
          addressee: input.addressee ?? null,
          question: input.question,
          options: input.options,
          allowFreeText: input.allow_free_text,
          context: input.context ?? null,
          expiresAt: new Date(now + seconds * 1000),
        });
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
      const final = await decisions.wait(requested.id, { timeoutMs: seconds * 1000 + 1000, ...(call?.signal ? { signal: call.signal } : {}) });
      if (final.status === 'pending') {
        await decisions.cancel(final.id).catch(() => undefined);
        return fail('Waiting for the decision was stopped; the run was stopped.');
      }
      const outcome = decisionOutcome(final);
      if (outcome.status !== 'timed_out') return ok(outcome);
      const recommended = input.options.findIndex((o) => o.recommended);
      return ok({
        ...outcome,
        ...(recommended >= 0 ? { recommended: { key: CHOICE_KEYS[recommended], choice: input.options[recommended]!.label } } : {}),
        note: 'Nobody answered in time. If you go on without the answer, state in your reply which option you took and why, so people can see and change it; do not take an irreversible step without an answer.',
      });
    },
  });
}

export const decisionTools: ToolDomain = {
  tools: (s) => [askChoices(s), requestDecision(s)],
};
