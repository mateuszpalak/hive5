import type { ModuleContext } from '../../../sdk.ts';
import type { WorkflowsModule } from '../service.ts';
import { registerApprovalRoutes } from './approvals.ts';
import { registerAuthoringRoutes } from './authoring.ts';
import { createWorkflowRoutes } from './context.ts';
import { registerDefinitionSettingsRoutes } from './definition-settings.ts';
import { registerDefinitionRoutes } from './definitions.ts';
import { registerDeployCheckRoutes } from './deploy-checks.ts';
import { registerEvidenceRoutes } from './evidence.ts';
import { registerGateRuleRoutes } from './gate-rules.ts';
import { registerPullRequestRoutes } from './pull-requests.ts';
import { registerResultRoutes } from './results.ts';
import { registerRunRoutes } from './runs.ts';
import { registerStepRoutes } from './steps.ts';
import { registerTaskRoutes } from './tasks.ts';

export function registerRoutes(ctx: ModuleContext, mod: WorkflowsModule): void {
  const rt = createWorkflowRoutes(ctx, mod);
  registerAuthoringRoutes(rt);
  registerGateRuleRoutes(rt);
  registerApprovalRoutes(rt);
  registerResultRoutes(rt);
  registerRunRoutes(rt);
  registerEvidenceRoutes(rt);
  registerPullRequestRoutes(rt);
  registerDeployCheckRoutes(rt);
  registerStepRoutes(rt);
  registerTaskRoutes(rt);
  registerDefinitionRoutes(rt);
  registerDefinitionSettingsRoutes(rt);
}
