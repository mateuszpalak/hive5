import type { ModuleContext } from '../../../sdk.ts';
import type { WorkflowsModule } from '../service.ts';
import { registerApprovalRoutes } from './approvals.ts';
import { registerAuthoringRoutes } from './authoring.ts';
import { createWorkflowRoutes } from './context.ts';
import { registerDefinitionSettingsRoutes } from './definition-settings.ts';
import { registerDefinitionRoutes } from './definitions.ts';
import { registerEvidenceRoutes } from './evidence.ts';
import { registerGateRuleRoutes } from './gate-rules.ts';
import { registerResultRoutes } from './results.ts';
import { registerRunRoutes } from './runs.ts';
import { registerStepRoutes } from './steps.ts';
import { registerStreamRoutes } from './streams.ts';
import type { WorkStreams } from '../streams/core.ts';
import { registerTaskRoutes } from './tasks.ts';

export function registerRoutes(ctx: ModuleContext, mod: WorkflowsModule, streams: WorkStreams): void {
  const rt = createWorkflowRoutes(ctx, mod);
  registerAuthoringRoutes(rt);
  registerGateRuleRoutes(rt);
  registerApprovalRoutes(rt);
  registerResultRoutes(rt);
  registerStreamRoutes(rt, streams);
  registerRunRoutes(rt);
  registerEvidenceRoutes(rt);
  registerStepRoutes(rt);
  registerTaskRoutes(rt);
  registerDefinitionRoutes(rt);
  registerDefinitionSettingsRoutes(rt);
}
