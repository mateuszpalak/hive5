import { z } from 'zod';
import { envMsAtLeast, type ModuleContext } from '../../sdk.ts';

export const chatSettings = z
  .object({
    HIVE_CHAT_BATCH_MS: z
      .string()
      .optional()
      .transform((v) => {
        const n = v === undefined || v === '' ? NaN : Number(v);
        return Number.isFinite(n) ? Math.max(0, Math.min(n, 30_000)) : null;
      }),
    HIVE_CHAT_REMINDER_TICK_MS: envMsAtLeast(1000),
    HIVE_CHAT_TTL_SWEEP_MS: envMsAtLeast(1000),
  })
  .transform((e) => ({ batchMs: e.HIVE_CHAT_BATCH_MS, reminderTickMs: e.HIVE_CHAT_REMINDER_TICK_MS, ttlSweepMs: e.HIVE_CHAT_TTL_SWEEP_MS }));
export type ChatContext = ModuleContext<z.output<typeof chatSettings>>;
