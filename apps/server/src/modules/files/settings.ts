import { z } from 'zod';
import { envString, type ModuleContext } from '../../sdk.ts';
import { filesLimitsFromEnv } from './config.ts';

export const filesSettings = z.object({ HIVE_ATTACHMENT_MAX_BYTES: envString, HIVE_ATTACHMENT_URL_TTL_S: envString }).transform((e) => ({ limits: filesLimitsFromEnv(e) }));
export type FilesContext = ModuleContext<z.output<typeof filesSettings>>;
