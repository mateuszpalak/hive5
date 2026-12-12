import { z } from 'zod';

export const ORG_SETUP_STEPS = ['project', 'device', 'device_online', 'ai_provider', 'ai_account', 'agents', 'team'] as const;
export type OrgSetupStep = (typeof ORG_SETUP_STEPS)[number];

export const orgSetupSchema = z.object({
  role: z.string().nullable(),
  devices: z.array(z.object({ name: z.string(), online: z.boolean(), preferred: z.boolean() })),
  aiAccounts: z.array(z.object({ provider: z.string(), connected: z.boolean(), account: z.string().nullable(), fiveHourUsedPercent: z.number().nullable() })),
  installed: z.array(z.object({ kind: z.string(), slug: z.string(), name: z.string(), version: z.string(), enabled: z.boolean(), updateAvailable: z.boolean() })),
  modulesOff: z.array(z.string()),
  projects: z.array(z.string()),
  people: z.number().int(),
  agents: z.array(z.object({ name: z.string(), builtIn: z.boolean() })),
  missing: z.array(z.enum(ORG_SETUP_STEPS)),
});
export type OrgSetup = z.infer<typeof orgSetupSchema>;

export const orgSetupResponseSchema = z.object({ status: orgSetupSchema });
export type OrgSetupResponse = z.infer<typeof orgSetupResponseSchema>;
