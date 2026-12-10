import type { ModuleContext } from '../../../sdk.ts';
import type { LinearBridge } from '../linear-bridge.ts';
import type { TasksServiceImpl } from '../service.ts';
import { taskRoutes } from './access.ts';
import { registerBoardRoutes } from './boards.ts';
import { registerColumnRoutes } from './columns.ts';
import { registerCommentRoutes } from './comments.ts';
import { registerLinearRoutes } from './linear.ts';
import { registerPickerRoutes } from './pickers.ts';
import { registerTaskRoutes } from './tasks.ts';

export function registerRoutes(ctx: ModuleContext, service: TasksServiceImpl, linear: LinearBridge): void {
  const rt = taskRoutes(ctx, service, linear);
  registerBoardRoutes(rt);
  registerTaskRoutes(rt);
  registerColumnRoutes(rt);
  registerPickerRoutes(rt);
  registerCommentRoutes(rt);
  registerLinearRoutes(rt);
}
