import type { AgentPermissionMode } from '@hive/contracts';

/**
 * Tool permission policy for Hive permission modes, independent of the SDK:
 * - read_only: only tools without side effects run; everything else is denied
 * - ask_first: read-only tools run, others need a human approval (agent becomes "blocked")
 * - full: everything runs
 */

/**
 * Claude Code built-in tools that do not modify anything. WebFetch is deliberately absent: it can
 * send data to any URL (exfiltration after a prompt injection), so it needs approval in ask_first
 * and is unavailable in read_only.
 */
export const READ_ONLY_BUILTINS = new Set([
  'Read',
  'Glob',
  'Grep',
  'LS',
  'NotebookRead',
  'WebSearch',
  'TodoWrite',
  'TodoRead',
  // the task list of newer Claude Code versions (no side effects outside the session)
  'TaskCreate',
  'TaskUpdate',
  'TaskList',
  'TaskGet',
  'Skill',
  'ToolSearch',
  'BashOutput',
  'ListMcpResourcesTool',
  'ReadMcpResourceTool',
]);

/** Built-ins that need an interactive human in the CLI — there is none in Hive. */
export const INTERACTIVE_BUILTINS = ['AskUserQuestion', 'ExitPlanMode', 'EnterPlanMode'];

/**
 * PLQ-433 „Najpierw plan”: in a planning session Claude's own plan mode is on and `ExitPlanMode`
 * hands the plan to Hive5 (`ProviderSessionOptions.submitPlan`); the other interactive built-ins
 * stay off.
 */
export const PLANNING_INTERACTIVE_BUILTINS = INTERACTIVE_BUILTINS.filter((t) => t !== 'ExitPlanMode');

/** Built-ins removed entirely from read-only sessions. */
export const WRITE_BUILTINS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'KillShell', 'Task', 'Agent'];

export type PermissionDecision = 'allow' | 'deny' | 'ask';

/** MCP tool name as Claude Code sees it. */
export function mcpToolName(server: string, tool: string): string {
  return `mcp__${server}__${tool}`;
}

export function decidePermission(mode: AgentPermissionMode, toolName: string, readOnlyTools: ReadonlySet<string>): PermissionDecision {
  if (INTERACTIVE_BUILTINS.includes(toolName)) return 'deny';
  const readOnly = READ_ONLY_BUILTINS.has(toolName) || readOnlyTools.has(toolName);
  if (mode === 'full') return 'allow';
  if (readOnly) return 'allow';
  return mode === 'read_only' ? 'deny' : 'ask';
}

/** Short Polish description of a tool call for approval prompts. */
export function describeToolCall(toolName: string, input: unknown): string {
  const rec = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const s = (k: string) => (typeof rec[k] === 'string' ? (rec[k] as string) : '');
  switch (toolName) {
    case 'Bash':
      return `Uruchomienie polecenia: ${s('command').slice(0, 300)}`;
    case 'Write':
      return `Zapis pliku ${s('file_path')}`;
    case 'Edit':
    case 'MultiEdit':
      return `Edycja pliku ${s('file_path')}`;
    case 'NotebookEdit':
      return `Edycja notatnika ${s('notebook_path')}`;
    default: {
      const m = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(toolName);
      return m ? `Narzędzie ${m[2]} (${m[1]})` : `Narzędzie ${toolName}`;
    }
  }
}
