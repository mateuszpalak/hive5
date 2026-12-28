import type { AgentPermissionMode } from '@hive/contracts';

export const READ_ONLY_BUILTINS = new Set([
  'Read',
  'Glob',
  'Grep',
  'LS',
  'NotebookRead',
  'WebSearch',
  'TodoWrite',
  'TodoRead',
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

export const INTERACTIVE_BUILTINS = ['AskUserQuestion', 'ExitPlanMode', 'EnterPlanMode'];

export const PLANNING_INTERACTIVE_BUILTINS = INTERACTIVE_BUILTINS.filter((t) => t !== 'ExitPlanMode');

export const WRITE_BUILTINS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'KillShell', 'Task', 'Agent'];

export type PermissionDecision = 'allow' | 'deny' | 'ask';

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

export function describeToolCall(toolName: string, input: unknown): string {
  const rec = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const s = (k: string) => (typeof rec[k] === 'string' ? (rec[k] as string) : '');
  switch (toolName) {
    case 'Bash':
      return `Run command: ${s('command').slice(0, 300)}`;
    case 'Write':
      return `Write file ${s('file_path')}`;
    case 'Edit':
    case 'MultiEdit':
      return `Edit file ${s('file_path')}`;
    case 'NotebookEdit':
      return `Edit notebook ${s('notebook_path')}`;
    default: {
      const m = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(toolName);
      return m ? `Tool ${m[2]} (${m[1]})` : `Tool ${toolName}`;
    }
  }
}
