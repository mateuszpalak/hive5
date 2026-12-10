import { MCP_TOOLS } from '../mcp.ts';
import type { KnowledgeRoutes } from './access.ts';

export function registerMcpInfoRoute(rt: KnowledgeRoutes): void {
  const { ctx, app, member } = rt;

  app.get('/mcp-info', member, async () => ({
    url: `${ctx.config.baseUrl.replace(/\/+$/, '')}/mcp`,
    serverName: 'hive',
    tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description })),
  }));
}
