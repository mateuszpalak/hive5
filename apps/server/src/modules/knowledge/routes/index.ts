import type { ModuleContext } from '../../../sdk.ts';
import type { SemanticIndex } from '../semantic/index.ts';
import type { Knowledge } from '../service.ts';
import { knowledgeRoutes } from './access.ts';
import { registerCodeRoutes } from './code.ts';
import { registerDocRoutes } from './docs.ts';
import { registerMcpInfoRoute } from './mcp-info.ts';
import { registerMemoryRoutes } from './memories.ts';
import { registerRuleRoutes } from './rules.ts';
import { registerSemanticRoutes } from './semantic.ts';

export function registerRoutes(ctx: ModuleContext, k: Knowledge, semantic: SemanticIndex): void {
  const rt = knowledgeRoutes(ctx, k, semantic);
  registerDocRoutes(rt);
  registerMemoryRoutes(rt);
  registerRuleRoutes(rt);
  registerSemanticRoutes(rt);
  registerCodeRoutes(rt);
  registerMcpInfoRoute(rt);
}
