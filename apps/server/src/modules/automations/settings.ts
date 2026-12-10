import { z } from 'zod';
import { envOffWhenZero, type ModuleContext } from '../../sdk.ts';

export const automationsSettings = z.object({ HIVE_AUTOMATIONS_BACKGROUND: envOffWhenZero }).transform((e) => ({ background: e.HIVE_AUTOMATIONS_BACKGROUND }));
export type AutomationsContext = ModuleContext<z.output<typeof automationsSettings>>;
