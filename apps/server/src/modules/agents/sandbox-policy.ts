import type { ToolDefinition } from '@hive/plugin-sdk';

export const HIVE_MCP_SERVER = 'hive';

export function mcpToolName(server: string, tool: string): string {
  return `mcp__${server}__${tool}`;
}

export function readOnlyToolNames(tools: Pick<ToolDefinition, 'name' | 'readOnly'>[], server = HIVE_MCP_SERVER): string[] {
  return tools.filter((t) => t.readOnly === true).map((t) => mcpToolName(server, t.name));
}
