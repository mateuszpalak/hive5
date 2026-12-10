import { z } from 'zod';
import { envOffWhenZero, type ModuleContext } from '../../sdk.ts';

export const dashboardSettings = z.object({ HIVE_DASHBOARD_BACKGROUND: envOffWhenZero }).transform((e) => ({ background: e.HIVE_DASHBOARD_BACKGROUND }));
export type DashboardContext = ModuleContext<z.output<typeof dashboardSettings>>;
