import type { FilesService } from '../attachments.ts';
import type { TeamService } from '../team.ts';
import type { DashboardService } from '../dashboard.ts';
import type { InboxService } from '../inbox.ts';
import type { FeaturesService } from '../features.ts';
import type { ModulesService } from '../org-modules.ts';
import type { ChatService } from './chat.ts';
import type { AgentsService, ProvidersService } from './agents.ts';
import type { MarketplaceService } from './marketplace.ts';
import type { TasksService } from './tasks.ts';
import type { WorkflowsService } from './workflows.ts';
import type { AutomationsService } from './automations.ts';
import type { AppsService } from './apps.ts';
import type { KnowledgeService } from './knowledge.ts';
import type { RunOrphansPort, RunnersService } from './runners.ts';
import type { A2AService } from './a2a.ts';
import type { CanvasService } from './canvas.ts';
import type { HivePorts } from './ports.ts';
import type { GithubService } from './github.ts';
import type { TailscaleService } from './tailscale.ts';
import type { DeviceWorkspaceService } from './device-workspace.ts';

export interface HiveServices extends HivePorts {
  chat: ChatService;
  agents: AgentsService;
  providers: ProvidersService;
  marketplace: MarketplaceService;
  tasks: TasksService;
  workflows: WorkflowsService;
  automations: AutomationsService;
  apps: AppsService;
  knowledge: KnowledgeService;
  runners: RunnersService;
  a2a: A2AService;
  files: FilesService;
  team: TeamService;
  dashboard: DashboardService;
  inbox: InboxService;
  features: FeaturesService;
  modules: ModulesService;
  canvas: CanvasService;
  runOrphans: RunOrphansPort;
  github: GithubService;
  tailscale: TailscaleService;
  deviceWorkspace: DeviceWorkspaceService;
}

export type HiveServiceName = keyof HiveServices & string;
