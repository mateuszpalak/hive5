import { z } from 'zod';
import { envCsv, type ModuleContext } from '../../sdk.ts';

export const a2aSettings = z.object({ HIVE_A2A_ALLOWED_PRIVATE_HOSTS: envCsv }).transform((e) => ({ allowedPrivateHosts: e.HIVE_A2A_ALLOWED_PRIVATE_HOSTS }));
export type A2AContext = ModuleContext<z.output<typeof a2aSettings>>;
