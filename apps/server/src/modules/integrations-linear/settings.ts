import { z } from 'zod';
import { envOffWhenZero, type ModuleContext } from '../../sdk.ts';

export const linearSettings = z.object({ HIVE_TASKS_LINEAR_SCHEDULER: envOffWhenZero }).transform((e) => ({ linearScheduler: e.HIVE_TASKS_LINEAR_SCHEDULER }));
export type LinearContext = ModuleContext<z.output<typeof linearSettings>>;
