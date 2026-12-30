import type { ToolDefinition } from '@hive/plugin-sdk';
import { approvalTools } from './tools/approvals.ts';
import { browserTools } from './tools/browser.ts';
import { chatTools } from './tools/chat.ts';
import { decisionTools } from './tools/decisions.ts';
import { flowTools } from './tools/flow.ts';
import { knowledgeTools } from './tools/knowledge.ts';
import { memoryTools } from './tools/memory.ts';
import { setupTools } from './tools/setup.ts';
import { actionTools } from './tools/actions.ts';
import { statusTools } from './tools/status.ts';
import { taskTools } from './tools/tasks.ts';
import { toolScope, type HiveToolsContext, type ToolDomain } from './tools/shared.ts';
import { workflowTools } from './tools/workflows.ts';

export { canAgentRead } from './tools/knowledge.ts';
export type { HiveToolsContext } from './tools/shared.ts';

const TOOL_DOMAINS: readonly ToolDomain[] = [
  knowledgeTools,
  memoryTools,
  taskTools,
  chatTools,
  approvalTools,
  decisionTools,
  workflowTools,
  statusTools,
  setupTools,
  actionTools,
  browserTools,
  flowTools,
];

export function buildHiveTools(c: HiveToolsContext): ToolDefinition[] {
  const scope = toolScope(c);
  const off = new Set(c.modulesOff ?? []);
  return TOOL_DOMAINS.filter((d) => !off.has(d.module ?? '')).flatMap((d) => d.tools(scope));
}
