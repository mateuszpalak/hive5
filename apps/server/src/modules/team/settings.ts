import { z } from 'zod';
import { envOffWhenZero, type ModuleContext } from '../../sdk.ts';

export const teamSettings = z.object({ HIVE_TEAM_BACKGROUND: envOffWhenZero }).transform((e) => ({ background: e.HIVE_TEAM_BACKGROUND }));
export type TeamContext = ModuleContext<z.output<typeof teamSettings>>;
