import type { Id } from '@hive/contracts';
import type { ToolDefinition, ToolResult } from '@hive/plugin-sdk';
import type { Db } from '../../../sdk.ts';
import { deniedMessage, type ApprovalCenter, type ApprovalOutcome } from '../approvals.ts';
import { stableJson } from '../refuse-and-continue.ts';
import { acceptedInput, argumentsOf } from '../run-mcp.ts';
import { unusedApprovals, useApproval } from '../runtime-repo.ts';
import { HIVE_MCP_SERVER, mcpToolName } from '../sandbox-policy.ts';

export const APPROVED_CALL_WINDOW_SECONDS = 10 * 60;
export const MAX_WAITING_QUESTIONS = 10;

const MAX_DETAIL = 20_000;
const TOO_MANY_QUESTIONS = `This call needs a person's approval, and ${MAX_WAITING_QUESTIONS} questions of this run already wait for one. Wait for those answers first.`;
const APPROVAL_GONE = 'The approval of this call was already used. Call the tool again to ask for a new one.';
const CALLER_GONE = 'The caller closed the connection before the call was allowed.';

export interface ToolGateDeps {
  db: Db;
  approvals: Pick<ApprovalCenter, 'pendingForRun'>;
  runId: Id;
  ask(input: { kind: 'tool'; title: string; detail: string; tool: string; toolInput: unknown; signal?: AbortSignal }): Promise<ApprovalOutcome>;
}

const refuse = (content: string): ToolResult => ({ content, isError: true });

async function useMatchingApproval(d: ToolGateDeps, def: ToolDefinition, tool: string, input: unknown): Promise<boolean> {
  const called = stableJson(input);
  for (const approval of await unusedApprovals(d.db, { runId: d.runId, tool, withinSeconds: APPROVED_CALL_WINDOW_SECONDS })) {
    const approved = acceptedInput(def, approval.input);
    if (approved.ok && stableJson(approved.input) === called && (await useApproval(d.db, approval.id))) return true;
  }
  return false;
}

async function askAndUse(d: ToolGateDeps, def: ToolDefinition, tool: string, input: unknown, signal: AbortSignal | undefined): Promise<ToolResult | null> {
  if (d.approvals.pendingForRun(d.runId).length >= MAX_WAITING_QUESTIONS) return refuse(TOO_MANY_QUESTIONS);
  const toolInput = argumentsOf(def, input);
  const outcome = await d.ask({
    kind: 'tool',
    title: `Tool ${def.name} (${HIVE_MCP_SERVER})`,
    detail: JSON.stringify(toolInput, null, 2).slice(0, MAX_DETAIL),
    tool,
    toolInput,
    ...(signal ? { signal } : {}),
  });
  if (!outcome.approved) return refuse(deniedMessage(outcome));
  if (signal?.aborted) return refuse(CALLER_GONE);
  if (outcome.fullAccess) return null;
  const used = outcome.approvalId ? await useApproval(d.db, outcome.approvalId) : await useMatchingApproval(d, def, tool, input);
  return used ? null : refuse(APPROVAL_GONE);
}

export function requireApprovedCalls(tools: readonly ToolDefinition[], d: ToolGateDeps): ToolDefinition[] {
  return tools.map((def) => {
    if (def.readOnly) return def;
    const tool = mcpToolName(HIVE_MCP_SERVER, def.name);
    return {
      ...def,
      handler: async (input, ctx) => {
        if (!(await useMatchingApproval(d, def, tool, input))) {
          const refused = await askAndUse(d, def, tool, input, ctx.signal);
          if (refused) return refused;
        }
        return def.handler(input, ctx);
      },
    };
  });
}
